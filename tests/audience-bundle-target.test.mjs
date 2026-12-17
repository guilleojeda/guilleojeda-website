import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { renderInfra, renderAudienceInfra } from "../scripts/render-infra.mjs";

const require = createRequire(import.meta.url);
for (const [name, render, role] of [
  ["AudienceApi", renderAudienceInfra, "reader"],
  ["ContentStatsCollector", renderInfra, "collector"]
]) {
  test(name + " starts from the rendered stack and reaches the intended database without legacy fallback", async () => {
    const template = render();
    assert.ok(Buffer.byteLength(template) < 1024 * 1024);
    const fn = JSON.parse(template).Resources[name].Properties;
    const calls = [];
    const env = {
      ...fn.Environment.Variables,
      STATS_BUCKET:"guilleojeda-website-sitebucket-example",
      AUDIENCE_ROLE_ARN:"arn:aws:iam::719535286359:role/" + name,
      AUDIENCE_CATALOG_CLUSTER_ARN:"arn:aws:rds:us-east-1:719535286359:cluster:guilleojeda-audience-aurora-example",
      AUDIENCE_CATALOG_SECRET_ARN:"arn:aws:secretsmanager:us-east-1:719535286359:secret:guilleojeda-audience/" + role + "-abcdef",
      AUDIENCE_CURSOR_KEY:Buffer.alloc(32,1).toString("base64url")
    };
    const module = {exports:{}};
    function offline(id) {
      if (id.startsWith("node:")) return require(id);
      assert.ok(id.startsWith("@aws-sdk/"),id);
      return Object.fromEntries(Object.keys(require(id)).map(type => [type, class {
        constructor(input) {this.type=type;this.input=input;}
        async send(command) {
          calls.push([type,command.type,command.input]);
          throw Object.assign(new Error("offline"),{name:"AccessDeniedException"});
        }
      }]));
    }
    new Function("module","exports","require","process","console",fn.Code.ZipFile)(
      module,module.exports,offline,{env},{info(){},error(){},warn(){},log(){}});
    if (role === "collector") await assert.rejects(module.exports.handler({action:"publish"}, {}));
    else {
      const response = await module.exports.handler({rawPath:"/api/audience",requestContext:{http:{method:"GET"}},rawQueryString:"",queryStringParameters:{}});
      assert.equal(response.statusCode,500);
    }
    assert.deepEqual(calls.map(([client,command])=>[client,command]),[["RDSDataClient","BeginTransactionCommand"]]);
    const request=calls[0][2];
    assert.equal(request.database,"audience_production");
    assert.equal(request.secretArn,env.AUDIENCE_CATALOG_SECRET_ARN);
    assert.equal(request.resourceArn,env.AUDIENCE_CATALOG_CLUSTER_ARN);
  });
}
