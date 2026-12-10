import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { bundleLambda, renderInfra } from "../scripts/render-infra.mjs";

const rendered = JSON.parse(renderInfra());
const resources = rendered.Resources;

function entriesOfType(type) {
  return Object.entries(resources).filter(([, resource]) => resource.Type === type);
}

function oneOfType(type) {
  const matches = entriesOfType(type);
  assert.equal(matches.length, 1, `expected one ${type} resource`);
  return matches[0];
}

function siteBucketEntry() {
  const resource = resources.SiteBucket;
  assert.equal(resource?.Type, "AWS::S3::Bucket", "the existing site bucket must remain attached");
  return ["SiteBucket", resource];
}

function statementsIn(value) {
  const statements = [];
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (Array.isArray(node.Statement)) statements.push(...node.Statement);
    for (const child of Object.values(node)) visit(child);
  }
  visit(value);
  return statements;
}

function actionList(statement) {
  return (Array.isArray(statement.Action) ? statement.Action : [statement.Action]).filter(Boolean);
}

function referencesResource(value, logicalId) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => referencesResource(item, logicalId));
  if (value.Ref === logicalId) return true;
  if (Array.isArray(value["Fn::GetAtt"]) && value["Fn::GetAtt"][0] === logicalId) return true;
  const substitution = Array.isArray(value["Fn::Sub"]) ? value["Fn::Sub"][0] : value["Fn::Sub"];
  if (typeof substitution === "string" && new RegExp(`\\$\\{${logicalId}(?:\\.[A-Za-z0-9]+)?\\}`).test(substitution)) return true;
  return Object.values(value).some((child) => referencesResource(child, logicalId));
}

function roleTrustedBy(service) {
  return Object.entries(resources).filter(([logicalId, resource]) => {
    if (resource.Type !== "AWS::IAM::Role") return false;
    const trust = JSON.stringify(resource.Properties?.AssumeRolePolicyDocument ?? {});
    return trust.includes(service) && trust.includes("sts:AssumeRole");
  });
}

function policyStatementsForRole(role) {
  return statementsIn(role.Properties?.Policies ?? []);
}

function hasAction(statement, action) {
  return actionList(statement).includes(action);
}

test("the rendered template embeds the real collector and one bounded daily collection path", () => {
  const collectorPath = new URL("../infra/content-stats-collector.cjs", import.meta.url);
  assert.ok(existsSync(collectorPath), "expected the collector source at infra/content-stats-collector.cjs");
  const collectorSource = bundleLambda(fileURLToPath(collectorPath));

  const [collectorId, collector] = oneOfType("AWS::Lambda::Function");
  assert.equal(collector.Properties.Runtime, "nodejs24.x");
  assert.equal(collector.Properties.Handler, "index.handler");
  assert.equal(collector.Properties.Timeout, 900);
  assert.equal(Object.hasOwn(collector.Properties, "ReservedConcurrentExecutions"), false,
    "the final collector uses shared regional concurrency without reserving capacity");
  assert.equal(collector.Properties.Code.ZipFile, collectorSource, "Lambda must embed the actual collector source");
  const environment = collector.Properties.Environment?.Variables ?? {};
  const [bucketId] = siteBucketEntry();
  assert.ok(referencesResource(environment.STATS_BUCKET, bucketId), "collector must reuse the existing site bucket");
  assert.equal(environment.STATS_INPUT_KEY, "_content-stats/inputs.json");
  assert.equal(environment.STATS_OUTPUT_KEY, "content-stats/v1/current.json");
  assert.ok(referencesResource(environment.STATS_STATE_BUCKET, "AudienceDataBucket"),
    "current facts must live in the separate private data bucket");
  assert.equal(environment.STATS_STATE_KEY, "audience/v1/current.json");

  const [, schedule] = oneOfType("AWS::Scheduler::Schedule");
  assert.equal(schedule.Properties.State, "ENABLED", "the final template resumes daily collection");
  assert.equal(schedule.Properties.ScheduleExpression, "cron(15 9 * * ? *)");
  assert.equal(schedule.Properties.ScheduleExpressionTimezone, "America/Argentina/Cordoba");
  assert.deepEqual(schedule.Properties.FlexibleTimeWindow, { Mode: "OFF" });
  assert.ok(referencesResource(schedule.Properties.Target?.Arn, collectorId), "daily schedule must invoke the collector");
  assert.equal(schedule.Properties.Target?.Input, '{"action":"refresh"}',
    "daily schedule must pass the collector's explicit refresh action");
  assert.equal(schedule.Properties.Target?.RetryPolicy?.MaximumRetryAttempts, 1);
  assert.equal(schedule.Properties.Target?.RetryPolicy?.MaximumEventAgeInSeconds, 3600);

  const [, eventInvokeConfig] = oneOfType("AWS::Lambda::EventInvokeConfig");
  assert.ok(referencesResource(eventInvokeConfig.Properties.FunctionName, collectorId));
  assert.equal(eventInvokeConfig.Properties.MaximumRetryAttempts, 1);
  assert.equal(eventInvokeConfig.Properties.MaximumEventAgeInSeconds, 3600);

  const [, logGroup] = oneOfType("AWS::Logs::LogGroup");
  assert.equal(logGroup.Properties.RetentionInDays, 30);
  assert.ok(JSON.stringify(logGroup.Properties).includes(collectorId), "log group must be associated with the collector");
});

test("collector and scheduler roles grant only their required object and invoke access", () => {
  const collectorRoles = roleTrustedBy("lambda.amazonaws.com");
  assert.equal(collectorRoles.length, 1, "expected one Lambda execution role");
  const [collectorRoleId, collectorRole] = collectorRoles[0];
  const collectorStatements = policyStatementsForRole(collectorRole);
  const s3Statements = collectorStatements.filter((statement) => actionList(statement).some((action) => action.startsWith("s3:")));
  const reads = collectorStatements.filter((statement) => hasAction(statement, "s3:GetObject") &&
    referencesResource(statement.Resource, "SiteBucket"));
  const writes = collectorStatements.filter((statement) => hasAction(statement, "s3:PutObject") &&
    referencesResource(statement.Resource, "SiteBucket"));
  const [collectorId, collector] = oneOfType("AWS::Lambda::Function");
  const [bucketId] = siteBucketEntry();
  assert.ok(referencesResource(collector.Properties.Role, collectorRoleId), "Lambda must use the inspected execution role");
  const publicStatements = s3Statements.filter((statement) => referencesResource(statement.Resource, bucketId));
  assert.equal(publicStatements.length, 2, "existing public access stays limited to inputs, fallback and aggregate");
  assert.equal(reads.length, 1, "collector should have one exact-object read grant for inputs and fallback");
  assert.equal(writes.length, 1, "collector should have one aggregate write grant");
  assert.equal(reads[0].Effect, "Allow");
  assert.equal(writes[0].Effect, "Allow");
  assert.ok(referencesResource(reads[0].Resource, bucketId), "input grant must use the existing site bucket");
  assert.ok(referencesResource(writes[0].Resource, bucketId), "output grant must use the existing site bucket");
  assert.ok(JSON.stringify(reads[0].Resource).includes("/_content-stats/inputs.json"));
  assert.ok(JSON.stringify(writes[0].Resource).includes("/content-stats/v1/current.json"));
  assert.ok(!JSON.stringify(reads[0].Resource).includes("*"), "input access must name the exact protected object");
  assert.ok(!JSON.stringify(writes[0].Resource).includes("*"), "output access must name the exact aggregate object");
  const readResources = Array.isArray(reads[0].Resource) ? reads[0].Resource : [reads[0].Resource];
  assert.equal(readResources.length, 2, "retention needs only the protected input and last-success aggregate");
  assert.ok(readResources.every((resource) => referencesResource(resource, bucketId)));
  assert.equal(readResources.filter((resource) => JSON.stringify(resource).includes("/_content-stats/inputs.json")).length, 1);
  assert.equal(readResources.filter((resource) => JSON.stringify(resource).includes("/content-stats/v1/current.json")).length, 1);
  assert.ok(publicStatements.every((statement) => actionList(statement).every((action) =>
    action === "s3:GetObject" || action === "s3:PutObject")), "the site bucket must not gain broader access");
  assert.equal(publicStatements.some((statement) => hasAction(statement, "s3:ListBucket")), false);

  const stateStatements = s3Statements.filter((statement) => referencesResource(statement.Resource, "AudienceDataBucket"));
  assert.ok(stateStatements.length > 0, "the collector needs access to the private current state");
  assert.equal(s3Statements.length, publicStatements.length + stateStatements.length,
    "no wildcard or third-bucket grant may escape the inspected boundaries");
  const stateActions = new Set(stateStatements.flatMap(actionList));
  assert.deepEqual([...stateActions].sort(), ["s3:GetObject", "s3:ListBucket", "s3:PutObject"].sort());
  for (const statement of stateStatements) {
    assert.equal(statement.Effect, "Allow");
    for (const action of actionList(statement)) {
      assert.ok(["s3:GetObject", "s3:PutObject", "s3:ListBucket"].includes(action), "state access excludes deletes and unrelated operations");
      const grantedResources = Array.isArray(statement.Resource) ? statement.Resource : [statement.Resource];
      assert.ok(grantedResources.every((value) => referencesResource(value, "AudienceDataBucket")));
      if (action === "s3:ListBucket") {
        assert.ok(grantedResources.every((value) => !JSON.stringify(value).includes("*") &&
          !JSON.stringify(value).includes("audience/v1/")),
          "ListBucket names the private bucket so absent objects are distinguishable from denial");
      } else {
        assert.ok(grantedResources.every((value) => /\/audience\/v1\/(?:current\.json|inputs\.json|history\/(?:personal-site|youtube|donde-aprendo-aws|robot-runner|simple-aws|cloudy-things|aws-for-engineers)\/\*)"}$/.test(JSON.stringify(value))),
          "object access names only current facts, owner inputs, and the allowed history prefixes");
      }
    }
  }
  for (const action of ["s3:GetObject", "s3:PutObject"]) {
    const paths = stateStatements.filter((statement) => hasAction(statement, action))
      .flatMap((statement) => [statement.Resource].flat());
    const expectedKeys = ["audience/v1/current.json", "audience/v1/history/personal-site/*", "audience/v1/history/youtube/*",
      "audience/v1/history/donde-aprendo-aws/*", "audience/v1/history/robot-runner/*",
      "audience/v1/history/simple-aws/*", "audience/v1/history/cloudy-things/*",
      "audience/v1/history/aws-for-engineers/*"];
    if (action === "s3:GetObject") expectedKeys.push("audience/v1/inputs.json");
    assert.equal(paths.length, expectedKeys.length);
    for (const key of expectedKeys) {
      assert.ok(paths.some((path) => JSON.stringify(path).endsWith(`/${key}"}`)), `${action} must allow ${key}`);
    }
  }

  const logActions = new Set(["logs:CreateLogStream", "logs:PutLogEvents"]);
  const logging = collectorStatements.filter((statement) => actionList(statement).some((action) => logActions.has(action)));
  const grantedLogActions = new Set(logging.flatMap(actionList));
  for (const action of logActions) assert.ok(grantedLogActions.has(action), `collector must be able to ${action}`);
  assert.ok(logging.every((statement) => statement.Effect === "Allow"));
  assert.ok(logging.every((statement) => actionList(statement).every((action) => logActions.has(action))));
  assert.ok(logging.every((statement) => JSON.stringify(statement.Resource).includes("/aws/lambda/")));

  const schedulerRoles = roleTrustedBy("scheduler.amazonaws.com");
  assert.equal(schedulerRoles.length, 1, "expected one Scheduler target role");
  const [schedulerRoleId, schedulerRole] = schedulerRoles[0];
  const schedulerStatements = policyStatementsForRole(schedulerRole);
  const [, schedule] = oneOfType("AWS::Scheduler::Schedule");
  assert.ok(referencesResource(schedule.Properties.Target.RoleArn, schedulerRoleId), "schedule must use the inspected Scheduler role");
  assert.equal(schedulerStatements.length, 1, "Scheduler role should grant no unrelated permissions");
  const invokes = schedulerStatements.filter((statement) => hasAction(statement, "lambda:InvokeFunction"));
  assert.equal(invokes.length, 1, "Scheduler should have one collector invoke grant");
  assert.equal(invokes[0].Effect, "Allow");
  assert.deepEqual(actionList(invokes[0]), ["lambda:InvokeFunction"]);
  assert.ok(referencesResource(invokes[0].Resource, collectorId));
  assert.ok(!JSON.stringify(invokes[0].Resource).includes("*"), "Scheduler invoke access must name the collector");
});

test("CloudFront is denied protected inputs and site CI can read only collector templates", () => {
  const bucketPolicies = entriesOfType("AWS::S3::BucketPolicy")
    .filter(([, policy]) => referencesResource(policy.Properties.Bucket, "SiteBucket"));
  assert.equal(bucketPolicies.length, 1, "expected the existing bucket policy to be extended");
  const bucketStatements = statementsIn(bucketPolicies[0][1].Properties.PolicyDocument);
  const protectedInputDenies = bucketStatements.filter((statement) => {
    const text = JSON.stringify(statement);
    return statement.Effect === "Deny" && hasAction(statement, "s3:GetObject") &&
      text.includes("_content-stats/*") && text.includes("cloudfront.amazonaws.com");
  });
  assert.equal(protectedInputDenies.length, 1, "CloudFront needs an explicit deny for protected inputs");
  assert.ok(JSON.stringify(protectedInputDenies[0].Condition).includes("SiteDistribution"));

  const deploymentRoles = Object.entries(resources).filter(([, resource]) => {
    if (resource.Type !== "AWS::IAM::Role") return false;
    return JSON.stringify(resource.Properties?.AssumeRolePolicyDocument ?? {}).includes("token.actions.githubusercontent.com");
  });
  assert.equal(deploymentRoles.length, 1, "expected the existing GitHub deployment role");
  const ciStatements = policyStatementsForRole(deploymentRoles[0][1]);
  const publicOutputDenies = ciStatements.filter((statement) => {
    return statement.Effect === "Deny" && hasAction(statement, "s3:PutObject") &&
      JSON.stringify(statement.Resource).includes("/content-stats/*");
  });
  assert.equal(publicOutputDenies.length, 1, "site CI needs an explicit deny for collector output");
  const ciObjectReads = ciStatements.filter((statement) => hasAction(statement, "s3:GetObject"));
  assert.equal(ciObjectReads.length, 1, "site CI needs only the CloudFormation template read");
  assert.deepEqual(actionList(ciObjectReads[0]), ["s3:GetObject"]);
  assert.match(JSON.stringify(ciObjectReads[0].Resource), /\/_content-stats\/templates\/\*/);
  assert.equal(JSON.stringify(ciObjectReads[0].Resource).includes("inputs.json"), false);
  assert.equal(JSON.stringify(ciObjectReads[0].Resource).includes("content-stats/v1/current.json"), false);

  const unnecessaryResourceTypes = Object.values(resources).map((resource) => resource.Type).filter((type) =>
    /AWS::(?:SSM::Parameter|SecretsManager::Secret|Cognito::|ApiGateway::Authorizer|ApiGateway::ApiKey)/.test(type)
  );
  assert.deepEqual(unnecessaryResourceTypes, [], "Phase 1 does not need credential or authorization resources");
});

test("the existing private site bucket, distribution, and routing remain attached", () => {
  const [bucketId] = siteBucketEntry();
  const [distributionId, distribution] = oneOfType("AWS::CloudFront::Distribution");
  const routingFunctions = entriesOfType("AWS::CloudFront::Function");
  assert.equal(routingFunctions.length, 1, "the existing language routing function must remain");
  const [routingFunctionId, routingFunction] = routingFunctions[0];
  const routingSource = readFileSync(new URL("../infra/cloudfront-routing.js", import.meta.url), "utf8").trimEnd() + "\n";
  assert.equal(routingFunction.Properties.FunctionCode, routingSource);
  assert.ok(referencesResource(distribution.Properties.DistributionConfig.Origins, bucketId));
  assert.ok(referencesResource(distribution.Properties.DistributionConfig.DefaultCacheBehavior.FunctionAssociations, routingFunctionId));
  assert.ok(resources[distributionId]);
});

test("shared audience facts stay encrypted and private outside the public origins and deployment role", () => {
  const bucket = resources.AudienceDataBucket;
  assert.equal(bucket?.Type, "AWS::S3::Bucket", "shared facts need a separate private data bucket");
  assert.equal(entriesOfType("AWS::S3::Bucket").length, 2);
  assert.equal(bucket.DeletionPolicy, "Retain");
  assert.equal(bucket.UpdateReplacePolicy, "Retain");
  assert.deepEqual(bucket.Properties.PublicAccessBlockConfiguration, {
    BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true
  });
  assert.deepEqual(bucket.Properties.OwnershipControls, { Rules: [{ ObjectOwnership: "BucketOwnerEnforced" }] });
  assert.deepEqual(bucket.Properties.BucketEncryption, {
    ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }]
  });
  assert.equal(Object.hasOwn(bucket.Properties, "WebsiteConfiguration"), false);
  assert.equal(Object.hasOwn(bucket.Properties, "LifecycleConfiguration"), false,
    "current facts have no automatic expiry");

  for (const [, distribution] of entriesOfType("AWS::CloudFront::Distribution")) {
    assert.equal(referencesResource(distribution.Properties.DistributionConfig.Origins, "AudienceDataBucket"), false,
      "the data bucket cannot be a CloudFront origin");
  }
  for (const [roleId, role] of entriesOfType("AWS::IAM::Role")) {
    const isCollector = roleTrustedBy("lambda.amazonaws.com").some(([id]) => id === roleId);
    if (isCollector) continue;
    const grants = policyStatementsForRole(role).filter((statement) => statement.Effect === "Allow" &&
      actionList(statement).some((action) => action.startsWith("s3:")));
    assert.ok(grants.every((statement) => !referencesResource(statement.Resource, "AudienceDataBucket")),
      `${roleId} must not receive data-bucket access`);
    assert.ok(grants.every((statement) =>
      (Array.isArray(statement.Resource) ? statement.Resource : [statement.Resource])
        .every((value) => referencesResource(value, "SiteBucket"))),
      `${roleId} may only access the existing site bucket, without a grant that could cover private data`);
  }
  for (const [, policy] of entriesOfType("AWS::S3::BucketPolicy")) {
    if (!referencesResource(policy.Properties.Bucket, "AudienceDataBucket")) continue;
    const grants = statementsIn(policy.Properties.PolicyDocument).filter((statement) => statement.Effect === "Allow");
    assert.equal(grants.length, 0, "no bucket-policy grant exposes private facts to another principal");
  }
});

test("the collector reads only the operator-selected provider secrets and no credential value enters infrastructure", () => {
  const [collectorId, collector] = oneOfType("AWS::Lambda::Function");
  const [[collectorRoleId, role]] = roleTrustedBy("lambda.amazonaws.com");
  const secretParameter = rendered.Parameters.BeehiivApiKeySecretArn;
  assert.ok(secretParameter, "the operator must provide the already-created Beehiiv secret ARN");
  assert.equal(secretParameter.Type, "String");
  assert.equal(typeof secretParameter.AllowedPattern, "string", "the reference must require a complete secret ARN");
  const matches = new RegExp(`^(?:${secretParameter.AllowedPattern})$`);
  assert.ok(matches.test("arn:aws:secretsmanager:us-east-1:719535286359:secret:guilleojeda-website/content-stats/beehiiv-api-key-AbCdEf"));
  assert.equal(matches.test("*"), false);
  assert.equal(matches.test("arn:aws:secretsmanager:us-east-1:719535286359:secret:*"), false);
  assert.deepEqual(collector.Properties.Environment.Variables.BEEHIIV_API_KEY_SECRET_ARN, { Ref: "BeehiivApiKeySecretArn" });
  const statements = policyStatementsForRole(role);
  const reads = statements.filter((statement) => actionList(statement).some((action) => action.startsWith("secretsmanager:")));
  assert.equal(reads.length, 4, "the collector has only the four exact provider secret grants");
  for (const secret of ["BeehiivApiKeySecretArn", "YouTubeApiKeySecretArn", "DondeSignupsSecretArn", "RobotMetricsSecretArn"]) {
    const grant = reads.find(({ Resource }) => referencesResource(Resource, secret));
    assert.equal(grant.Effect, "Allow");
    assert.deepEqual(actionList(grant), ["secretsmanager:GetSecretValue"]);
    assert.deepEqual(grant.Resource, { Ref: secret }, "IAM must reference the exact secret");
  }
  assert.ok(referencesResource(collector.Properties.Role, collectorRoleId));
  assert.ok(resources[collectorId]);
  const ssmReads = statements.filter((statement) => actionList(statement).some((action) => action.startsWith("ssm:")));
  assert.equal(ssmReads.length, 1, "Google OAuth should add one exact SSM parameter read without changing Beehiiv's secret boundary");
  assert.deepEqual(actionList(ssmReads[0]), ["ssm:GetParameter"]);
  assert.deepEqual(ssmReads[0].Resource, { Ref: "GoogleOAuthParameterArn" });
  assert.equal(entriesOfType("AWS::SecretsManager::Secret").length, 0, "credential contents and the separately created secret remain operator-owned");
});

test("Google OAuth uses one exact SSM parameter reference without broad credential access", () => {
  const [collectorId, collector] = oneOfType("AWS::Lambda::Function");
  const [[collectorRoleId, role]] = roleTrustedBy("lambda.amazonaws.com");
  const parameter = rendered.Parameters.GoogleOAuthParameterArn;
  assert.ok(parameter, "the operator must provide the Google OAuth parameter ARN");
  assert.equal(parameter.Type, "String");
  assert.equal(typeof parameter.AllowedPattern, "string", "the reference must require a complete SSM parameter ARN");
  const matches = new RegExp(`^(?:${parameter.AllowedPattern})$`);
  assert.ok(matches.test("arn:aws:ssm:us-east-1:123456789012:parameter/guilleojeda-website/content-stats/google-oauth"));
  for (const invalidArn of [
    "arn:aws:ssm:us-east-1:123456789012:parameter/*",
    "arn:aws:ssm:us-east-1:123456789012:parameter/",
    "arn:aws:ssm:us-east-1:123456789012:*",
    "arn:aws:secretsmanager:us-east-1:123456789012:secret:google-oauth",
    "*"
  ]) {
    assert.equal(matches.test(invalidArn), false, `invalid Google OAuth parameter ARN accepted: ${invalidArn}`);
  }

  const environment = collector.Properties.Environment?.Variables ?? {};
  assert.deepEqual(environment.GOOGLE_OAUTH_PARAMETER_ARN, { Ref: "GoogleOAuthParameterArn" });
  const statements = policyStatementsForRole(role);
  const ssmReads = statements.filter((statement) => actionList(statement).some((action) => action.startsWith("ssm:")));
  assert.equal(ssmReads.length, 1, "collector should have one SSM read grant");
  assert.deepEqual(actionList(ssmReads[0]), ["ssm:GetParameter"]);
  assert.deepEqual(ssmReads[0].Resource, { Ref: "GoogleOAuthParameterArn" });
  assert.equal(JSON.stringify(ssmReads[0].Resource).includes("*"), false, "SSM access must name one exact parameter");
  assert.equal(statements.some((statement) => actionList(statement).some((action) => action === "ssm:GetParameters" || action === "ssm:DescribeParameters" || action === "ssm:PutParameter")), false);
  assert.equal(statements.some((statement) => actionList(statement).some((action) => action.startsWith("kms:"))), false, "AWS-managed SSM encryption needs no broad KMS grant");
  assert.ok(referencesResource(collector.Properties.Role, collectorRoleId));
  assert.ok(resources[collectorId]);
  assert.equal(entriesOfType("AWS::SSM::Parameter").length, 0, "the operator-owned OAuth parameter remains outside the stack");
  assert.equal(entriesOfType("AWS::SecretsManager::Secret").length, 0, "credential values remain outside the stack");
  assert.equal(Object.keys(environment).some((key) => /CLIENT|SECRET|TOKEN/i.test(key)
    && !["GOOGLE_OAUTH_PARAMETER_ARN", "BEEHIIV_API_KEY_SECRET_ARN", "YOUTUBE_API_KEY_SECRET_ARN",
      "DONDE_SIGNUPS_SECRET_ARN", "ROBOT_METRICS_SECRET_ARN"].includes(key)), false,
  "credential values must not enter collector environment variables");
});
