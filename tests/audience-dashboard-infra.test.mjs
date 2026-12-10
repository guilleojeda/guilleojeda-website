import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as crypto from "node:crypto";
import { runInNewContext } from "node:vm";
import test from "node:test";

import { renderInfra } from "../scripts/render-infra.mjs";

let renderAudienceInfra;
let audienceRendererLoadError;
try {
  ({ renderAudienceInfra } = await import("../scripts/render-infra.mjs"));
  if (typeof renderAudienceInfra !== "function") {
    throw new Error("scripts/render-infra.mjs does not export renderAudienceInfra()");
  }
} catch (error) {
  audienceRendererLoadError = error;
}

function requireAudienceRenderer() {
  if (audienceRendererLoadError) {
    throw new Error(
      `Phase 3 product interface missing: ${audienceRendererLoadError instanceof Error
        ? audienceRendererLoadError.message
        : String(audienceRendererLoadError)}`
    );
  }
  return renderAudienceInfra;
}

function renderAudienceTemplate(options) {
  const rendered = requireAudienceRenderer()(options);
  assert.equal(typeof rendered, "string", "renderAudienceInfra() returns template JSON text");
  return JSON.parse(rendered);
}

function entriesOfType(resources, type) {
  return Object.entries(resources).filter(([, resource]) => resource?.Type === type);
}

function referencesResource(value, logicalId) {
  if (typeof value === "string") return value === logicalId;
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => referencesResource(item, logicalId));
  if (value.Ref === logicalId) return true;
  if (Array.isArray(value["Fn::GetAtt"]) && value["Fn::GetAtt"][0] === logicalId) return true;
  const substitution = Array.isArray(value["Fn::Sub"]) ? value["Fn::Sub"][0] : value["Fn::Sub"];
  if (typeof substitution === "string" && new RegExp(`\\$\\{${logicalId}(?:\\.[A-Za-z0-9]+)?\\}`).test(substitution)) {
    return true;
  }
  return Object.values(value).some((child) => referencesResource(child, logicalId));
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

function findResourceByReference(resources, value, type) {
  return Object.entries(resources).find(([logicalId, resource]) =>
    (!type || resource.Type === type) && referencesResource(value, logicalId)
  );
}

function cloudFormationSubText(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "Fn::Sub")) return "";
  return Array.isArray(value["Fn::Sub"]) ? value["Fn::Sub"][0] : value["Fn::Sub"];
}

function referencesAny(value, logicalIds) {
  return logicalIds.some((logicalId) => referencesResource(value, logicalId));
}

function fakePasswordVerifier(credentials) {
  return createHash("sha256").update(credentials, "utf8").digest("hex");
}

function authPrefixFromCode(code) {
  const patterns = [
    /credentials\.slice\(\s*0\s*,\s*\d+\s*\)\s*!==\s*["']([^"']+:)/,
    /(?:credentials|value)\.(?:startsWith|indexOf)\(\s*["']([^"']+:)/,
    /(?:credentials|value).*?!==\s*["']([^"']+:)["']/
  ];
  for (const pattern of patterns) {
    const prefix = code.match(pattern)?.[1];
    if (prefix) return prefix;
  }
  throw new Error("AudienceViewerAuth must pin one explicit Basic credential prefix");
}

function invokeViewerAuth(code, request) {
  const event = { request };
  return runInNewContext(`${code}; handler(event)`, {
    event,
    Buffer,
    require: (name) => {
      if (name !== "crypto") throw new Error(`Unexpected CloudFront Function dependency ${name}`);
      return crypto;
    }
  });
}

function requestFor({ method = "GET", uri = "/", authorization, apiKey } = {}) {
  const headers = {};
  if (authorization !== undefined) headers.authorization = { value: authorization };
  if (apiKey !== undefined) headers["x-api-key"] = { value: apiKey };
  return { method, uri, headers, querystring: {}, cookies: {} };
}

function assertUnauthorized(response) {
  assert.equal(response.statusCode, 401);
  assert.match(response.headers?.["www-authenticate"]?.value ?? "", /^Basic /);
  assert.equal(response.headers?.["cache-control"]?.value, "no-store");
}

function distributionBehaviors(distribution) {
  const config = distribution.Properties?.DistributionConfig ?? {};
  return [
    { name: "default", behavior: config.DefaultCacheBehavior },
    ...(config.CacheBehaviors ?? []).map((behavior) => ({ name: behavior.PathPattern, behavior }))
  ];
}

function assertCachingDisabled(template, behavior, name) {
  const cachePolicyId = behavior.CachePolicyId;
  if (cachePolicyId === "4135ea2d-6df8-44a3-9df3-4b5a84be39ad") return;
  const cachePolicyEntry = findResourceByReference(template.Resources, cachePolicyId, "AWS::CloudFront::CachePolicy");
  assert.ok(cachePolicyEntry, `${name} must use CloudFront's disabled cache policy or an explicit disabled policy`);
  const policy = cachePolicyEntry[1].Properties?.CachePolicyConfig ?? {};
  assert.equal(policy.MinTTL, 0, `${name} cache policy min TTL`);
  assert.equal(policy.DefaultTTL, 0, `${name} cache policy default TTL`);
  assert.equal(policy.MaxTTL, 0, `${name} cache policy max TTL`);
}

function audienceResources(template) {
  const resources = template.Resources ?? {};
  const distributions = entriesOfType(resources, "AWS::CloudFront::Distribution");
  assert.equal(distributions.length, 1, "audience template must contain one private distribution");
  const [distributionId, distribution] = distributions[0];
  const config = distribution.Properties?.DistributionConfig ?? {};
  const origins = config.Origins ?? [];

  const urlEntries = entriesOfType(resources, "AWS::Lambda::Url");
  assert.equal(urlEntries.length, 1, "audience template must contain one API Lambda URL");
  const [apiUrlId, apiUrl] = urlEntries[0];
  const apiFunctions = entriesOfType(resources, "AWS::Lambda::Function")
    .filter(([logicalId]) => referencesResource(apiUrl.Properties?.TargetFunctionArn, logicalId));
  assert.equal(apiFunctions.length, 1, "the API URL must target one Lambda function");
  const [apiId, api] = apiFunctions[0];

  const authFunctions = entriesOfType(resources, "AWS::CloudFront::Function")
    .filter(([, resource]) => resource.Properties?.FunctionConfig?.Runtime === "cloudfront-js-2.0");
  assert.equal(authFunctions.length, 1, "audience template must contain one runtime 2.0 viewer function");
  const [authId, auth] = authFunctions[0];

  const bucketCandidates = entriesOfType(resources, "AWS::S3::Bucket")
    .filter(([logicalId]) => origins.some((origin) => referencesResource(origin, logicalId)));
  assert.equal(bucketCandidates.length, 1, "the distribution must have one private static S3 bucket origin");
  const [bucketId, bucket] = bucketCandidates[0];

  return {
    resources,
    distributionId,
    distribution,
    config,
    apiUrlId,
    apiUrl,
    apiId,
    api,
    authId,
    auth,
    bucketId,
    bucket
  };
}

test("public CloudFormation remains independent from the private dashboard viewer stack", () => {
  const publicTemplate = JSON.parse(renderInfra());
  for (const logicalId of [
    "AudienceDistribution",
    "AudienceAssetsBucket",
    "AudienceApi",
    "AudienceApiUrl",
    "AudienceViewerAuth"
  ]) {
    assert.equal(Object.hasOwn(publicTemplate.Resources ?? {}, logicalId), false,
      `public infrastructure must not acquire the private dashboard resource ${logicalId}`);
  }

  const publicPolicies = statementsIn(publicTemplate.Resources);
  assert.equal(publicPolicies.some((statement) => referencesAny(statement, ["AudienceAssetsBucket", "AudienceApi"])), false,
    "the public collector/deployer policies must not gain dashboard asset or API access");
});

test("audience renderer has the explicit override shape and renders a separate stack", () => {
  const template = renderAudienceTemplate();
  const boundary = audienceResources(template);
  const ids = [boundary.distributionId, boundary.bucketId, boundary.apiId, boundary.apiUrlId, boundary.authId];
  assert.equal(new Set(ids).size, ids.length, "the private stack resources must be distinct");
  assert.notEqual(JSON.stringify(template), renderInfra(),
    "audience rendering must not reuse the public template output");
});

test("audience assets are private S3 content behind a SigV4 CloudFront origin", () => {
  const template = renderAudienceTemplate();
  const { resources, bucketId, bucket, distributionId, config } = audienceResources(template);
  assert.deepEqual(bucket.Properties.PublicAccessBlockConfiguration, {
    BlockPublicAcls: true,
    BlockPublicPolicy: true,
    IgnorePublicAcls: true,
    RestrictPublicBuckets: true
  });
  assert.deepEqual(bucket.Properties.OwnershipControls, {
    Rules: [{ ObjectOwnership: "BucketOwnerEnforced" }]
  });
  assert.deepEqual(bucket.Properties.BucketEncryption, {
    ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }]
  });
  assert.equal(Object.hasOwn(bucket.Properties, "WebsiteConfiguration"), false,
    "dashboard assets must not use a public S3 website endpoint");

  const aliases = config.Aliases ?? [];
  assert.equal(aliases.includes("guilleojeda.com"), false,
    "the private dashboard distribution must not claim the public apex");
  assert.equal(aliases.includes("www.guilleojeda.com"), false,
    "the private dashboard distribution must not claim the public www host");
  const audienceUrlOutput = Object.values(template.Outputs ?? {})
    .find((output) => referencesResource(output.Value, distributionId));
  assert.ok(audienceUrlOutput, "the private distribution must expose an operator-usable URL output");

  const s3Oacs = entriesOfType(resources, "AWS::CloudFront::OriginAccessControl")
    .filter(([, resource]) => resource.Properties?.OriginAccessControlConfig?.OriginAccessControlOriginType === "s3");
  assert.equal(s3Oacs.length, 1, "audience assets need one S3 origin access control");
  assert.equal(s3Oacs[0][1].Properties.OriginAccessControlConfig.SigningBehavior, "always");
  assert.equal(s3Oacs[0][1].Properties.OriginAccessControlConfig.SigningProtocol, "sigv4");

  const assetOrigin = (config.Origins ?? []).find((origin) => referencesResource(origin, bucketId));
  assert.ok(assetOrigin, "the audience distribution must have a private S3 assets origin");
  assert.ok(referencesResource(assetOrigin.OriginAccessControlId, s3Oacs[0][0]),
    "the audience S3 origin must attach its SigV4 OAC");
  assert.equal(referencesAny(assetOrigin, ["SiteBucket", "SiteDistribution"]), false,
    "private assets must not be served from the public site origin");

  const assetPolicies = entriesOfType(resources, "AWS::S3::BucketPolicy")
    .filter(([, policy]) => referencesResource(policy.Properties?.Bucket, bucketId));
  assert.equal(assetPolicies.length, 1, "private assets need one inspectable bucket policy");
  const allows = statementsIn(assetPolicies[0][1].Properties.PolicyDocument)
    .filter((statement) => statement.Effect === "Allow");
  assert.ok(allows.length >= 1, "private assets need a CloudFront read grant");
  for (const statement of allows) {
    assert.deepEqual(statement.Principal, { Service: "cloudfront.amazonaws.com" });
    assert.deepEqual(actionList(statement), ["s3:GetObject"]);
    assert.ok(referencesResource(statement.Resource, bucketId));
    assert.ok(referencesResource(statement.Condition?.StringEquals?.["AWS:SourceArn"], distributionId));
    assert.equal(JSON.stringify(statement.Resource).includes("*"), true,
      "the object grant may cover the dashboard asset prefix but not another bucket");
  }
});

test("every private behavior is authenticated before an uncached origin, including API and assets", () => {
  const template = renderAudienceTemplate();
  const { resources, distribution, config, authId, apiUrlId, bucketId } = audienceResources(template);
  const behaviors = distributionBehaviors(distribution);
  assert.ok(behaviors.some(({ behavior }) => behavior.PathPattern === "api/*"),
    "the dashboard distribution must route /api/* separately");

  for (const { name, behavior } of behaviors) {
    assert.equal(behavior.ViewerProtocolPolicy, "redirect-to-https", `${name} must require HTTPS`);
    assertCachingDisabled(template, behavior, name);
    const associations = behavior.FunctionAssociations ?? [];
    assert.equal(associations.length, 1, `${name} must have one viewer-request auth association`);
    assert.equal(associations[0].EventType, "viewer-request", `${name} auth runs before origin access`);
    assert.ok(referencesResource(associations[0].FunctionARN, authId),
      `${name} must use the shared AudienceViewerAuth function`);
  }
  assert.equal(new Set(behaviors.map(({ behavior }) => JSON.stringify(behavior.FunctionAssociations))).size, 1,
    "default, API, and any assets behavior must share the same viewer gate");

  const apiBehavior = behaviors.find(({ behavior }) => behavior.PathPattern === "api/*").behavior;
  const apiMethods = apiBehavior.AllowedMethods ?? [];
  assert.deepEqual(config.DefaultCacheBehavior.AllowedMethods, ["GET", "HEAD"],
    "the assets behavior must remain read-only");
  assert.deepEqual([...apiMethods].sort(), ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"],
    "CloudFront's complete method set is needed for PUT and POST; the handler enforces the allowed routes");
  assert.deepEqual(apiBehavior.CachedMethods, ["GET", "HEAD"]);
  const apiOrigin = (config.Origins ?? []).find((origin) => referencesResource(origin, apiUrlId));
  const assetOrigin = (config.Origins ?? []).find((origin) => referencesResource(origin, bucketId));
  assert.ok(apiOrigin && assetOrigin, "the distribution must keep API and assets on separate origins");
  assert.equal(apiBehavior.TargetOriginId, apiOrigin.Id,
    "only the /api/* behavior may route to the private API origin");
  assert.equal(behaviors.filter(({ behavior }) => behavior.TargetOriginId === apiOrigin.Id).length, 1,
    "the private API origin must not be whitelisted by default or asset paths");
  assert.equal(config.DefaultCacheBehavior.TargetOriginId, assetOrigin.Id,
    "the default dashboard path must serve private static assets");

  const originRequestPolicyEntry = findResourceByReference(
    resources,
    apiBehavior.OriginRequestPolicyId,
    "AWS::CloudFront::OriginRequestPolicy"
  );
  assert.ok(originRequestPolicyEntry,
    "the API behavior must explicitly whitelist its query contract at the origin boundary");
  const originRequest = originRequestPolicyEntry[1].Properties?.OriginRequestPolicyConfig ?? {};
  const queryConfig = originRequest.QueryStringsConfig ?? {};
  const queryBehavior = String(queryConfig.QueryStringBehavior ?? "").toLowerCase();
  assert.ok(queryBehavior === "all" || queryBehavior === "whitelist" || queryBehavior === "allow-list",
    "the API origin must receive query strings");
  if (queryBehavior !== "all") {
    const queryNames = new Set((queryConfig.QueryStrings ?? queryConfig.QueryStringNames ?? []).map((name) => String(name).toLowerCase()));
    for (const name of ["start", "end", "language"]) {
      assert.equal(queryNames.has(name), true, `API query contract forwards ${name}`);
    }
  }
  const headerConfig = originRequest.HeadersConfig ?? {};
  assert.equal(headerConfig.HeaderBehavior, "whitelist");
  assert.deepEqual(headerConfig.Headers.map((header) => header.toLowerCase()).sort(),
    ["content-type", "if-match", "if-none-match", "origin"],
    "forward only the configurable write headers; OAC handles the reserved payload SHA256");
  assert.equal(String((originRequest.CookiesConfig ?? {}).CookieBehavior ?? "none").toLowerCase(), "none",
    "viewer cookies are not forwarded to the API origin");

  const errorResponses = config.CustomErrorResponses ?? [];
  const expectedErrorCodes = [400, 403, 404, 405, 414, 416, 500, 501, 502, 503, 504];
  assert.deepEqual(errorResponses.map((response) => response.ErrorCode).sort((a, b) => a - b), expectedErrorCodes,
    "private errors must all have explicit zero-error caching policy");
  for (const response of errorResponses) {
    assert.equal(response.ErrorCachingMinTTL, 0, `error ${response.ErrorCode} must not be cached`);
  }

  const viewerAuth = resources[authId];
  assert.equal(viewerAuth.Properties.FunctionConfig.Runtime, "cloudfront-js-2.0");
  assert.equal(viewerAuth.Properties.FunctionConfig.EventType, undefined,
    "the viewer request event belongs to the behavior association, not function configuration");
});

test("Lambda URL is IAM-protected and has exactly two CloudFront-scoped permissions", () => {
  const template = renderAudienceTemplate();
  const { resources, apiUrl, apiUrlId, apiId, distribution, distributionId, api, bucketId } = audienceResources(template);
  assert.equal(apiUrl.Type, "AWS::Lambda::Url");
  assert.equal(apiUrl.Properties.AuthType, "AWS_IAM");
  assert.ok(referencesResource(apiUrl.Properties.TargetFunctionArn, apiId));

  const apiOrigin = (distribution.Properties.DistributionConfig.Origins ?? [])
    .find((origin) => referencesResource(origin, apiUrlId));
  assert.ok(apiOrigin, "the API behavior must point to the IAM-protected Lambda URL origin");

  const lambdaOacs = entriesOfType(resources, "AWS::CloudFront::OriginAccessControl")
    .filter(([, resource]) => resource.Properties?.OriginAccessControlConfig?.OriginAccessControlOriginType === "lambda");
  assert.equal(lambdaOacs.length, 1, "the Lambda URL origin needs one SigV4 OAC");
  assert.ok(referencesResource(apiOrigin.OriginAccessControlId, lambdaOacs[0][0]));
  assert.equal(lambdaOacs[0][1].Properties.OriginAccessControlConfig.SigningBehavior, "always");
  assert.equal(lambdaOacs[0][1].Properties.OriginAccessControlConfig.SigningProtocol, "sigv4");

  const permissions = entriesOfType(resources, "AWS::Lambda::Permission")
    .filter(([, permission]) => referencesResource(permission.Properties?.FunctionName, apiId));
  assert.equal(permissions.length, 2, "the API URL needs exactly InvokeFunctionUrl and InvokeFunction permissions");
  assert.deepEqual(permissions.map(([, permission]) => permission.Properties.Action).sort(), [
    "lambda:InvokeFunction",
    "lambda:InvokeFunctionUrl"
  ]);
  for (const [, permission] of permissions) {
    assert.equal(permission.Properties.Principal, "cloudfront.amazonaws.com");
    assert.ok(referencesResource(permission.Properties.SourceArn, distributionId));
    assert.equal(JSON.stringify(permission.Properties.SourceArn).includes("*"), false,
      "Lambda URL permissions must name only the audience distribution");
    if (permission.Properties.Action === "lambda:InvokeFunction") {
      assert.equal(permission.Properties.InvokedViaFunctionUrl, true,
        "InvokeFunction must be constrained to Lambda URL invocation");
    }
    if (permission.Properties.Action === "lambda:InvokeFunctionUrl") {
      assert.equal(permission.Properties.FunctionUrlAuthType, "AWS_IAM",
        "InvokeFunctionUrl must require IAM authentication");
    }
  }

  const apiRoleEntry = findResourceByReference(resources, api.Properties.Role, "AWS::IAM::Role");
  assert.ok(apiRoleEntry, "AudienceApi must use an inspectable execution role");
  const apiStatements = statementsIn(apiRoleEntry[1].Properties?.Policies ?? []);
  const s3Allows = apiStatements.filter((statement) => statement.Effect === "Allow" && actionList(statement).some((action) => action.startsWith("s3:")));
  assert.ok(s3Allows.length >= 1, "the private API role must read the approved public and audience objects");
  const objectReads = s3Allows.filter((statement) => actionList(statement).includes("s3:GetObject"));
  const objectReadText = JSON.stringify(objectReads);
  assert.match(objectReadText, /_content-stats\/inputs\.json/,
    "the private API reads the exact protected inputs object");
  assert.match(objectReadText, /content-stats\/v1\/current\.json/,
    "the private API reads the exact published snapshot object");
  assert.match(objectReadText, /audience\/v1\/current\.json/,
    "the private API reads the exact audience current-state object");
  assert.match(objectReadText, /audience\/v1\/history\/personal-site\//,
    "the private API retains the personal-site history prefix");
  assert.equal(s3Allows.some((statement) => referencesResource(statement.Resource, bucketId)), false,
    "the private API must not read the viewer asset bucket directly");
  const readResources = objectReads.flatMap((statement) =>
    Array.isArray(statement.Resource) ? statement.Resource : [statement.Resource]);
  const expectedReadResources = [
    "arn:${AWS::Partition}:s3:::${SiteBucketName}/_content-stats/inputs.json",
    "arn:${AWS::Partition}:s3:::${SiteBucketName}/content-stats/v1/current.json",
    "arn:${AWS::Partition}:s3:::${AudienceDataBucketName}/audience/v1/current.json",
    "arn:${AWS::Partition}:s3:::${AudienceDataBucketName}/audience/v1/inputs.json",
    ...[
      "personal-site",
      "donde-aprendo-aws",
      "robot-runner",
      "simple-aws",
      "cloudy-things",
      "aws-for-engineers"
    ].map((source) => `arn:\${AWS::Partition}:s3:::\${AudienceDataBucketName}/audience/v1/history/${source}/*`)
  ];
  assert.deepEqual(readResources.map(cloudFormationSubText).sort(), expectedReadResources.sort(),
    "the API reads only the exact current, owner, and approved source-history objects");
  const allowed = apiStatements.filter(({ Effect }) => Effect === "Allow");
  const allowActions = allowed.flatMap(actionList);
  assert.ok(allowActions.every((action) =>
    ["s3:GetObject", "s3:PutObject", "lambda:InvokeFunction", "logs:CreateLogStream", "logs:PutLogEvents"].includes(action)),
  "the API has no other storage, execution or provider permissions");
  const writeResources = allowed.filter((statement) => actionList(statement).includes("s3:PutObject"))
    .flatMap((statement) => [statement.Resource].flat());
  assert.deepEqual(writeResources.map(cloudFormationSubText),
    ["arn:${AWS::Partition}:s3:::${AudienceDataBucketName}/audience/v1/inputs.json"],
    "the API can write exactly the owner document");
  const invocations = allowed.filter((statement) => actionList(statement).includes("lambda:InvokeFunction"));
  assert.deepEqual(invocations.map(({ Resource }) => Resource), [{ Ref: "AudienceCollectorArn" }]);
  const variables = api.Properties.Environment.Variables;
  assert.deepEqual(variables.AUDIENCE_COLLECTOR_ARN, { Ref: "AudienceCollectorArn" });
  assert.deepEqual(variables.AUDIENCE_ORIGIN, { Ref: "AudienceDashboardOrigin" });
  const originPattern = new RegExp(template.Parameters.AudienceDashboardOrigin.AllowedPattern);
  assert.equal(originPattern.test("https://d01234567890ab.cloudfront.net"), true);
  for (const invalid of ["https://d01234567890ab.cloudfront.net.evil.test", "http://d01234567890ab.cloudfront.net",
    "https://d01234567890ab.cloudfront.net/path", "https://guilleojeda.com"]) {
    assert.equal(originPattern.test(invalid), false, `invalid configured dashboard origin: ${invalid}`);
  }
  const collectorPattern = new RegExp(template.Parameters.AudienceCollectorArn.AllowedPattern);
  assert.equal(collectorPattern.test("arn:aws:lambda:us-east-1:719535286359:function:site-ContentStatsCollector"), true);
  assert.equal(collectorPattern.test("arn:aws:lambda:us-east-1:719535286359:function:*"), false);
});

test("collector may read the owner input through the same private bucket and the site deployer cannot read it", () => {
  const template = JSON.parse(renderInfra());
  const { ContentStatsCollector, ContentStatsCollectorExecutionRole, SiteDeploymentRole } = template.Resources;
  assert.ok(referencesResource(ContentStatsCollector.Properties.Role, "ContentStatsCollectorExecutionRole"));
  const collectorAllows = statementsIn(ContentStatsCollectorExecutionRole.Properties.Policies)
    .filter(({ Effect }) => Effect === "Allow");
  const ownerGrants = collectorAllows.filter(({ Resource }) =>
    JSON.stringify(Resource).includes("/audience/v1/inputs.json"));
  assert.equal(ownerGrants.length, 1);
  assert.deepEqual(actionList(ownerGrants[0]), ["s3:GetObject"]);
  assert.equal(cloudFormationSubText(ownerGrants[0].Resource),
    "${AudienceDataBucket.Arn}/audience/v1/inputs.json");
  assert.equal(collectorAllows.some((statement) => actionList(statement).includes("s3:PutObject") &&
    [statement.Resource].flat().map(cloudFormationSubText)
      .some((resource) => /AudienceDataBucket(?:\.Arn)?\}\/\*/.test(resource))), false);
  const deployerAllows = statementsIn(SiteDeploymentRole.Properties.Policies).filter(({ Effect }) => Effect === "Allow");
  assert.equal(deployerAllows.some((statement) => referencesResource(statement.Resource, "AudienceDataBucket")), false);
  assert.equal(deployerAllows.some((statement) => actionList(statement)
    .some((action) => /^(?:secretsmanager|ssm):/.test(action))), false);
});

test("YouTube acquisition is optional and restricted to its exact key and history namespace", () => {
  const template = JSON.parse(renderInfra());
  const { ContentStatsCollector, ContentStatsCollectorExecutionRole, SiteDeploymentRole } = template.Resources;
  const parameters = template.Parameters;
  const env = ContentStatsCollector.Properties.Environment.Variables;
  assert.equal(parameters.YouTubeApiKeySecretArn.Default, "", "unconfigured access leaves the connector inactive");
  assert.ok(referencesResource(env.YOUTUBE_API_KEY_SECRET_ARN, "YouTubeApiKeySecretArn"));
  const codeOnlyDeployerAllows = statementsIn(SiteDeploymentRole.Properties.Policies)
    .filter(({ Effect }) => Effect === "Allow");
  assert.equal(codeOnlyDeployerAllows.some(({ Resource }) =>
    referencesResource(Resource, "YouTubeApiKeySecretArn") ||
    JSON.stringify(Resource).includes("history/youtube")), false);
  const workerAllows = statementsIn(ContentStatsCollectorExecutionRole.Properties.Policies)
    .filter(({ Effect }) => Effect === "Allow");
  const secretGrant = workerAllows.filter(({ Resource }) => referencesResource(Resource, "YouTubeApiKeySecretArn"));
  assert.equal(secretGrant.length, 1);
  assert.deepEqual(actionList(secretGrant[0]), ["secretsmanager:GetSecretValue"]);
  assert.deepEqual(secretGrant[0].Resource, { Ref: "YouTubeApiKeySecretArn" });
  const historyGrant = workerAllows.filter(({ Resource }) =>
    JSON.stringify(Resource).includes("history/youtube"));
  assert.equal(historyGrant.length, 1);
  assert.deepEqual(actionList(historyGrant[0]).sort(), ["s3:GetObject", "s3:PutObject"]);
  assert.equal(cloudFormationSubText(historyGrant[0].Resource),
    "${AudienceDataBucket.Arn}/audience/v1/history/youtube/*");
});

test("phase 5 provider history uses exact private prefixes and optional worker-only secrets", () => {
  const template = JSON.parse(renderInfra());
  const { ContentStatsCollector, ContentStatsCollectorExecutionRole, SiteDeploymentRole } = template.Resources;
  const parameters = template.Parameters;
  const env = ContentStatsCollector.Properties.Environment.Variables;
  const optionalSecrets = [
    ["DondeSignupsSecretArn", "DONDE_SIGNUPS_SECRET_ARN"],
    ["RobotMetricsSecretArn", "ROBOT_METRICS_SECRET_ARN"]
  ];
  for (const [parameterId, environmentName] of optionalSecrets) {
    assert.equal(parameters[parameterId].Default, "", `${parameterId} is disabled until its selector is activated`);
    assert.ok(referencesResource(env[environmentName], parameterId));
    const grants = statementsIn(ContentStatsCollectorExecutionRole.Properties.Policies)
      .filter(({ Effect, Resource }) => Effect === "Allow" && referencesResource(Resource, parameterId));
    assert.equal(grants.length, 1, `${parameterId} is granted only to the collector role`);
    assert.deepEqual(actionList(grants[0]), ["secretsmanager:GetSecretValue"]);
    assert.deepEqual(grants[0].Resource, { Ref: parameterId });
  }

  const historyPolicy = ContentStatsCollectorExecutionRole.Properties.Policies
    .find((policy) => policy.PolicyName === "ReadAndSaveProviderAudienceHistory");
  assert.ok(historyPolicy, "the collector has a named phase-5 provider history policy");
  const historyStatements = statementsIn(historyPolicy.PolicyDocument)
    .filter(({ Effect }) => Effect === "Allow");
  assert.equal(historyStatements.length, 1);
  assert.deepEqual(actionList(historyStatements[0]).sort(), ["s3:GetObject", "s3:PutObject"]);
  assert.deepEqual(historyStatements[0].Resource.map(cloudFormationSubText).sort(), [
    "${AudienceDataBucket.Arn}/audience/v1/history/aws-for-engineers/*",
    "${AudienceDataBucket.Arn}/audience/v1/history/cloudy-things/*",
    "${AudienceDataBucket.Arn}/audience/v1/history/donde-aprendo-aws/*",
    "${AudienceDataBucket.Arn}/audience/v1/history/robot-runner/*",
    "${AudienceDataBucket.Arn}/audience/v1/history/simple-aws/*"
  ]);

  const deployerAllows = statementsIn(SiteDeploymentRole.Properties.Policies)
    .filter(({ Effect }) => Effect === "Allow");
  assert.equal(deployerAllows.some(({ Resource }) =>
    optionalSecrets.some(([parameterId]) => referencesResource(Resource, parameterId))), false,
  "the site deployment role cannot read phase-5 secrets");
  assert.equal(deployerAllows.some(({ Resource }) =>
    JSON.stringify(Resource).includes("audience/v1/history/")), false,
  "the site deployment role cannot read or write private provider history");
});

test("operator Basic verifier is NoEcho, rendered through Fn::Sub, and accepts no API-key bypass", () => {
  const template = renderAudienceTemplate();
  const { resources, authId } = audienceResources(template);
  const parameters = template.Parameters;
  const verifierEntries = Object.entries(parameters ?? {}).filter(([, parameter]) =>
    parameter.NoEcho === true && typeof parameter.AllowedPattern === "string" &&
    new RegExp(`^(?:${parameter.AllowedPattern})$`).test("a".repeat(64))
  );
  assert.equal(verifierEntries.length, 1, "the audience stack must have one operator-provided SHA-256 Basic verifier");
  const [parameterId, parameter] = verifierEntries[0];
  assert.match(parameterId, /Audience.*(?:Auth|Basic).*(?:Sha256|SHA256|Verifier)/i);
  assert.equal(Object.hasOwn(parameter, "Default"), false, "the Basic verifier must not have a checked-in default");

  const authCodeValue = resources[authId].Properties.FunctionCode;
  const authCode = cloudFormationSubText(authCodeValue);
  assert.ok(authCode, "AudienceViewerAuth must contain its source code");
  assert.ok(JSON.stringify(authCodeValue).includes(parameterId),
    "AudienceViewerAuth must consume the NoEcho verifier through CloudFormation substitution");
  assert.match(authCode, new RegExp(`\\$\\{${parameterId}\\}`),
    "AudienceViewerAuth must have an explicit verifier substitution point");

  const password = "phase3-fixture-password";
  const prefix = authPrefixFromCode(authCode);
  const credentials = `${prefix}${password}`;
  const verifier = fakePasswordVerifier(credentials);
  const injectedCode = authCode.replaceAll(`\${${parameterId}}`, verifier);
  assert.equal(injectedCode.includes(password), false);
  assert.equal(injectedCode.includes(Buffer.from(credentials, "utf8").toString("base64")), false);
  assert.equal(injectedCode.includes(verifier), true);

  for (const request of [
    requestFor(),
    requestFor({ uri: "/assets/dashboard.js" }),
    requestFor({ method: "HEAD", uri: "/assets/dashboard.js" }),
    requestFor({ uri: "/api/graph" }),
    requestFor({ method: "POST", uri: "/api/graph" }),
    requestFor({ uri: "/api/audience/forecast" }),
    requestFor({ method: "HEAD", uri: "/api/audience/forecast" }),
    requestFor({ method: "PUT", uri: "/api/audience/inputs" }),
    requestFor({ method: "POST", uri: "/api/audience/publish" }),
    requestFor({ uri: "/missing-private-route" }),
    requestFor({ uri: "/api/graph", apiKey: "a".repeat(64) })
  ]) {
    assertUnauthorized(invokeViewerAuth(injectedCode, request));
  }

  for (const authorization of [
    `Basic ${Buffer.from(`${prefix}wrong-password`, "utf8").toString("base64")}`,
    "Bearer not-a-basic-token",
    "Basic ???",
    `Basic ${Buffer.from(credentials, "utf8").toString("base64")}!`
  ]) {
    assertUnauthorized(invokeViewerAuth(injectedCode, requestFor({ uri: "/api/graph", authorization })));
  }

  const accepted = invokeViewerAuth(injectedCode, requestFor({
    uri: "/api/graph",
    authorization: `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`
  }));
  assert.equal(accepted.statusCode, undefined, "valid Basic credentials reach the origin");
  assert.equal(accepted.headers.authorization, undefined, "viewer credentials are stripped before OAC");
});

test("Phase 6 forwards the private forecast selectors through the existing protected API behavior", () => {
  const { resources, config } = audienceResources(renderAudienceTemplate());
  const behavior = config.CacheBehaviors.find(({ PathPattern }) => PathPattern === "api/*");
  const [, policy] = findResourceByReference(resources, behavior.OriginRequestPolicyId,
    "AWS::CloudFront::OriginRequestPolicy");
  const query = policy.Properties.OriginRequestPolicyConfig.QueryStringsConfig;
  assert.equal(query.QueryStringBehavior, "whitelist");
  assert.deepEqual([...query.QueryStrings].sort(),
    ["destination", "end", "history", "horizon", "language", "metric", "sort", "start", "surface"]);
});

