import test from 'node:test';
import assert from 'node:assert/strict';
import {createCatalogDataApi,runCatalog} from '../../scripts/audience-catalog.mjs';
import {runAudienceMeasurements} from '../../scripts/audience-measurements.mjs';
import history from '../../infra/audience-history.cjs';
import {normalizeMeasurementCut} from '../../scripts/build-audience-measurement-cut.mjs';

test('GA4 language provenance survives ordinary copies and JSON serialization',()=>{
 const row=history.normalizeGa4Rows({dimensionHeaders:[{name:'date'},{name:'pagePath'}],metricHeaders:[{name:'screenPageViews',type:'TYPE_INTEGER'}],rowCount:1,rows:[{dimensionValues:[{value:'20260101'},{value:'/blog/test'}],metricValues:[{value:'7'}]}],metadata:{timeZone:'UTC'}},{source:'aws-for-engineers',report:'traffic',startDate:'2026-01-01',endDate:'2026-01-31'}).rows[0];
 assert.equal(Object.keys(row).includes('languageBasis'),true);
 assert.equal({...row}.languageBasis,'path');
 assert.equal(JSON.parse(JSON.stringify(row)).languageBasis,'path');
});

test('S3 serialized provider provenance governs later language correction', { skip: process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE !== '1', timeout: 900000 }, async()=>{
 const api=await createCatalogDataApi();
 const catalog=c=>runCatalog(c,{dataApi:api});
 const measurements=c=>runAudienceMeasurements(c,{dataApi:api});
 const source='aws-for-engineers', rev='a'.repeat(40), path='/blog/test';
 const selector={propertyId:'424203315',hostname:'awsforengineers.com',timeZone:'UTC',recordedSince:'2026-01-01'};
 await catalog({action:'migrate'});await measurements({action:'migrate'});
 await catalog({action:'config',operationId:'config',expectedConfigRevision:null,artifact:{revision:rev,previousRevision:null,sources:[{id:source,acquisition:'manual',language:'en',selector}],references:{talks:[],deliveries:[],recordings:[],books:[],courses:[],assumptions:[],effort:[],activities:[]},measurement:{schemaVersion:15,definitionVersion:1,selectors:{[source]:{ga4:selector}}}}});
 await catalog({action:'add',operationId:'add',publication:{sourceId:source,providerId:'test',title:'Test',language:'en',publishedAt:'2026-01-01',url:'https://awsforengineers.com'+path,channel:'web'}});
 const pub=(await catalog({action:'get',sourceId:source,providerId:'test'})).publication;
 await catalog({action:'import',operationId:'route',publications:[],publicationPaths:[{surfaceId:source,path,publicationId:pub.id,validStart:'2026-01-01',validEnd:'2026-02-01',provenance:{type:'owner-record',reference:'test'}}]});
 const result=history.normalizeGa4Rows({dimensionHeaders:[{name:'date'},{name:'pagePath'}],metricHeaders:[{name:'screenPageViews',type:'TYPE_INTEGER'}],rowCount:1,rows:[{dimensionValues:[{value:'20260101'},{value:path}],metricValues:[{value:'7'}]}],metadata:{timeZone:'UTC'}},{source,report:'traffic',startDate:'2026-01-01',endDate:'2026-01-31'});
 assert.equal(result.rows[0].languageBasis,'path');
 const wire=JSON.stringify({schemaVersion:1,source,month:'2026-01',reports:{traffic:{selector,timeZone:'UTC',startDate:'2026-01-01',endDate:'2026-01-31',observedAt:'2026-02-03T12:00:00.000Z',status:'complete',rows:result.rows}}});
 const cut=normalizeMeasurementCut({history:{[source]:{'2026-01':JSON.parse(wire)}},ownerInputs:{},protectedInput:{}});
 const report=cut.historicalReports[0];
 await measurements({action:'import',operationId:'facts',expectedConfigRevision:rev,reports:[{report,expectedReportRevision:null}]});
 const saved=await measurements({action:'get-report',scope:report.scope,sliceKey:report.sliceKey});
 assert.equal(saved.rows[0].languageBasis,'path','SQL retains the acquired language provenance');
 assert.equal(saved.rows[0].views,7);
 const current=(await catalog({action:'get',id:pub.id})).publication;
 await catalog({action:'edit',operationId:'language-correction',id:pub.id,expectedRevision:current.revision,changes:{language:'es'},provenance:{source:'owner',reference:'test'}});
 const read=await measurements({action:'get-publication-history',publicationId:pub.id,start:'2026-01-01',end:'2026-02-01'});
 assert.equal(read.rows.length,1);
 assert.equal(read.rows[0].value,7,'the correction changes classification without changing views');
 console.log(JSON.stringify({producerBasis:result.rows[0].languageBasis,wireRow:JSON.parse(wire).reports.traffic.rows[0],persistedRow:saved.rows[0],afterCorrection:read.rows}));
 assert.equal(read.rows[0].language,'es','a path-inferred fact must follow the dated owner language correction after its real JSON storage boundary');
});
