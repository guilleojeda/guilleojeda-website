import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const scriptsDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryDirectory = resolve(scriptsDirectory, "..");
const defaultTemplatePath = resolve(repositoryDirectory, "infra/template.json");
const defaultFunctionPath = resolve(repositoryDirectory, "infra/cloudfront-routing.js");
const defaultCollectorPath = resolve(repositoryDirectory, "infra/content-stats-collector.cjs");
const collectorCodeMarker = "__CONTENT_STATS_COLLECTOR_CODE__";
const defaultAudienceTemplatePath = resolve(repositoryDirectory, "infra/audience-dashboard-template.json");
const defaultAudienceAuthPath = resolve(repositoryDirectory, "infra/audience-dashboard-auth.js");
const defaultAudienceApiPath = resolve(repositoryDirectory, "infra/audience-dashboard-api.cjs");

export function bundleLambda(entryPath) {
  return buildSync({
    absWorkingDir: repositoryDirectory,
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    external: ["@aws-sdk/*"],
    platform: "node",
    format: "cjs",
    target: "node24",
    // The hosted reader and collector share the SQL stores. Only the unbundled
    // operator runs migrations from files next to the source modules.
    define: { "import.meta.url": "undefined" },
    minify: true,
    legalComments: "inline"
  }).outputFiles[0].text;
}

/**
 * Render the deployable CloudFormation template from its readable source and
 * the authoritative CloudFront and collector sources.
 */
export function renderInfra({
  templatePath = defaultTemplatePath,
  functionPath = defaultFunctionPath,
  collectorPath = defaultCollectorPath
} = {}) {
  const template = JSON.parse(readFileSync(templatePath, "utf8"));
  const functionCode = readFileSync(functionPath, "utf8").trimEnd() + "\n";
  const collectorCode = bundleLambda(collectorPath);
  const functionResource = template.Resources?.SiteRouteFunction;

  if (!functionResource || functionResource.Properties?.FunctionCode !== "__CLOUDFRONT_FUNCTION_CODE__") {
    throw new Error("infra/template.json must contain the CloudFront Function code marker");
  }

  const collectorResources = Object.values(template.Resources ?? {}).filter((resource) =>
    resource.Type === "AWS::Lambda::Function" && resource.Properties?.Code?.ZipFile === collectorCodeMarker
  );
  if (collectorResources.length !== 1) {
    throw new Error(`infra/template.json must contain one Lambda code marker ${collectorCodeMarker}`);
  }

  functionResource.Properties.FunctionCode = functionCode;
  collectorResources[0].Properties.Code.ZipFile = collectorCode;
  const rendered = `${JSON.stringify(template, null, 2)}\n`;

  // Parse the final document as a last guard against malformed embedded code.
  JSON.parse(rendered);
  return rendered;
}

export function renderAudienceInfra({
  templatePath = defaultAudienceTemplatePath,
  authPath = defaultAudienceAuthPath,
  apiBundlePath
} = {}) {
  const template = JSON.parse(readFileSync(templatePath, "utf8"));
  const resources = Object.values(template.Resources ?? {});
  const api = resources.filter((resource) =>
    resource.Type === "AWS::Lambda::Function" && resource.Properties?.Code?.ZipFile === "__AUDIENCE_API_CODE__");
  const auth = resources.filter((resource) => resource.Type === "AWS::CloudFront::Function" &&
    JSON.stringify(resource.Properties?.FunctionCode).includes("__AUDIENCE_VIEWER_AUTH_CODE__"));
  if (api.length !== 1 || auth.length !== 1) throw new Error("Audience template must contain one API and one viewer authorization code marker");
  api[0].Properties.Code.ZipFile = apiBundlePath
    ? readFileSync(apiBundlePath, "utf8").trimEnd() + "\n" : bundleLambda(defaultAudienceApiPath);
  const authCode = readFileSync(authPath, "utf8").trimEnd() + "\n";
  const substitution = auth[0].Properties.FunctionCode?.["Fn::Sub"];
  if (substitution !== "__AUDIENCE_VIEWER_AUTH_CODE__") {
    throw new Error("Audience viewer authorization marker must use CloudFormation substitution");
  }
  auth[0].Properties.FunctionCode["Fn::Sub"] = authCode;
  return `${JSON.stringify(template, null, 2)}\n`;
}

function outputPathFromArgs(args) {
  const outputFlagIndex = args.findIndex((argument) => argument === "--output" || argument === "-o");
  if (outputFlagIndex === -1) {
    return null;
  }

  const outputPath = args[outputFlagIndex + 1];
  if (!outputPath || outputPath.startsWith("-")) {
    throw new Error("--output requires a file path");
  }
  return resolve(process.cwd(), outputPath);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const rendered = args.includes("--audience") ? renderAudienceInfra() : renderInfra();
    const outputPath = outputPathFromArgs(args);
    if (outputPath) {
      writeFileSync(outputPath, rendered, "utf8");
      process.stdout.write(`${outputPath}\n`);
    } else {
      process.stdout.write(rendered);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
