import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import vm from "node:vm";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { renderInfra, renderAudienceInfra } from '../scripts/render-infra.mjs';

const site = JSON.parse(renderInfra()).Resources;
const dashboard = JSON.parse(renderAudienceInfra()).Resources;
const api = dashboard.AudienceDistribution.Properties.DistributionConfig.CacheBehaviors
  .find(rule => rule.PathPattern === 'api/*');

test('F9 CloudFront carries the History, Forecast and Comparison filters, pages and revision tuple', () => {
  const policy = dashboard[api.OriginRequestPolicyId.Ref].Properties.OriginRequestPolicyConfig.QueryStringsConfig;
  const fields = ('start end language history panel source destination report publicationId configRevision dataRevision ' +
    'calculationVersion horizon metric sort surface activityId articleBasis evidenceCursor evidenceLimit evidencePage ' +
    'view talkActionId talkCount deliveryMinutes travelMinutes sampleIds').split(' ');
  const forwarded = key => policy.QueryStringBehavior === 'all' ||
    (policy.QueryStringBehavior === 'allExcept' && !policy.QueryStrings.includes(key)) ||
    (policy.QueryStringBehavior === 'whitelist' && policy.QueryStrings.includes(key));
  assert.deepEqual(fields.filter(key => !forwarded(key)), []);
});

test('F9 authenticated private distribution rejects writes even from an old open client', () => {
  assert.ok(api.FunctionAssociations.some(item => item.EventType === 'viewer-request'));
  assert.equal(dashboard[api.CachePolicyId.Ref].Properties.CachePolicyConfig.MaxTTL, 0);
  assert.deepEqual(api.AllowedMethods.filter(method => method !== 'OPTIONS').sort(), ['GET', 'HEAD']);
});

function grants(role) {
  return role.Properties.Policies.flatMap(policy => policy.PolicyDocument?.Statement ?? [])
    .filter(statement => statement.Effect === 'Allow')
    .flatMap(statement => [statement.Action].flat().map(action => [action, JSON.stringify(statement.Resource)]));
}

for (const [name, role] of [['reader', dashboard.AudienceApiRole], ['collector', site.ContentStatsCollectorExecutionRole]]) {
  test('F9 ' + name + ' can query Aurora without legacy S3 authority', () => {
    const permissions = grants(role);
    assert.ok(permissions.some(([action, resource]) => action === 'rds-data:ExecuteStatement' && resource !== '"*"'), 'scoped Data API');
    assert.doesNotMatch(JSON.stringify(permissions), /_content-stats|audience\/v1|audience\/candidate|AudienceDataBucket/);
    if (name === 'reader') {
      assert.deepEqual(permissions.filter(([action]) => /^(lambda:Invoke|s3:(Put|Delete))/.test(action)), []);
    } else {
      assert.ok(permissions.some(([action, resource]) => action === 's3:PutObject' && resource.includes('content-stats/v1/current.json')));
    }
  });
}

test('F9 CI has no SQL or secret grants and the scheduled action remains daily at 09:15 Cordoba', () => {
  assert.deepEqual(grants(site.SiteDeploymentRole).filter(([action]) => /^(rds-data:|secretsmanager:|\*$)/i.test(action)), []);
  const schedule = site.ContentStatsDailySchedule.Properties;
  assert.equal(schedule.ScheduleExpressionTimezone, 'America/Argentina/Cordoba');
  assert.equal(schedule.ScheduleExpression, 'cron(15 9 * * ? *)');
  assert.equal(schedule.State, 'ENABLED');
  assert.deepEqual(schedule.Target.Arn, {'Fn::GetAtt':['ContentStatsCollector','Arn']});
  assert.equal(JSON.parse(schedule.Target.Input).action, 'refresh');
});

const read = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
const html = read('audience-dashboard/index.html');

test('F9 shipped private page has no owner editor or publish control', () => {
  const dom = new JSDOM(html);
  try {
    assert.equal(dom.window.document.querySelectorAll('[data-audience-inputs],[data-audience-input-save],[data-audience-input-publish]').length, 0);
  } finally { dom.window.close(); }
});

test('F9 normal page starts with History and asks SQL choices without falling back to the owner document on failure', async () => {
  const dom = new JSDOM(html, {url:'https://dashboard.example.org/', runScripts:'outside-only'});
  const {window} = dom;
  const requests = [];
  try {
    window.fetch = async (url, options) => {
      requests.push({url:new URL(url, window.location.href), method:options?.method ?? 'GET'});
      return Response.json({error:'unavailable'}, {status:503});
    };
    window.eval(read('scripts/audience-dashboard.js'));
    await new Promise(resolve => setImmediate(resolve));
    const mode = window.document.querySelector('[data-audience-mode]');
    mode.value = 'forecast';
    mode.dispatchEvent(new window.Event('change'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.filter(({url,method}) => method !== 'GET' || !['/api/audience','/api/audience/forecast'].includes(url.pathname))
      .map(({url}) => url.pathname), []);
    assert.equal(requests[0]?.url.pathname, '/api/audience');
    assert.ok(requests.some(({url}) => url.pathname === '/api/audience/forecast' && url.searchParams.get('view') === 'choices'));
  } finally { window.close(); }
});

test('F9 deployed handler retires owner endpoints before any I/O, including a valid old publish', async () => {
  const calls = [];
  const require = createRequire(import.meta.url);
  const origin = 'https://dashboard.example.org';
  const module = {exports:{}};
  const env = {AUDIENCE_ORIGIN:origin, AUDIENCE_DATA_BUCKET:'private-copy', STATS_BUCKET:'public-copy', AUDIENCE_COLLECTOR_ARN:'old-collector'};
  vm.runInNewContext(dashboard.AudienceApi.Properties.Code.ZipFile, {
    module, exports:module.exports, process:{env}, Buffer, URL, URLSearchParams, AbortSignal, AbortController,
    TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone,
    require(name) {
      if (name.startsWith('node:')) return require(name);
      assert.ok(name.startsWith('@aws-sdk/'), name);
      return new Proxy({}, {get:(_, key) => class {
        async send() { calls.push(key); throw new Error('offline'); }
      }});
    }
  });
  const body = '{}';
  const headers = {origin, 'content-type':'application/json', 'x-amz-content-sha256':createHash('sha256').update(body).digest('hex')};
  const outcomes = [];
  for (const [method, route] of [['GET','inputs'],['HEAD','inputs'],['PUT','inputs'],['POST','publish']]) {
    const rawPath = '/api/audience/' + route;
    const response = await module.exports.handler({version:'2.0',rawPath,headers,rawQueryString:'',
      requestContext:{http:{method,path:rawPath}}, body:['PUT','POST'].includes(method) ? body : undefined});
    if (![404,405,410].includes(response.statusCode)) outcomes.push([method, route, response.statusCode]);
  }
  assert.deepEqual({calls,outcomes}, {calls:[], outcomes:[]});
});
