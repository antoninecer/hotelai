'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('private/app.html', 'utf8');
const server = fs.readFileSync('server.js', 'utf8');
const inline = [...app.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];

function runSnippet(source, context = {}) {
  const sandbox = { ...context };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox;
}

function appSnippet(start, end) {
  const a = inline.indexOf(start);
  assert.notEqual(a, -1, `missing app source: ${start}`);
  const b = inline.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing app source boundary: ${end}`);
  return inline.slice(a, b);
}

function reportRuntime() {
  const source = appSnippet('const DM_RULES=', 'const dmOwn=');
  return runSnippet(`${source}\nglobalThis.dmParse = dmParse;`, { DM_CC: {} });
}

const reportText = [
  '10-01 Hotel spa 238 6%',
  '10-02 Breakfast requests 200 5%',
  '10-03 Parking 150 4%',
  'Customers countries of origin',
  'United Kingdom 422 23%'
].join('\n');

 test('CSV upload normalization and parser produce the report topics', () => {
  const normalize = appSnippet('function dmFileNormalize(', 'async function dmReadFile');
  const runtime = runSnippet(`${normalize}\nglobalThis.dmFileNormalize = dmFileNormalize;`);
  const csv = 'Dialog ID,Dialog Name,Number,Percent\n10-01,Hotel spa,238,6%\n10-02,Breakfast requests,200,5%\n10-03,Parking,150,4%';
  const normalized = runtime.dmFileNormalize(csv, { name: 'demand.csv' });
  const parser = reportRuntime();
  const report = parser.dmParse(normalized);
  assert.ok(report);
  assert.deepEqual(Array.from(report.topics, row => row[0]), ['spa', 'food', 'parking']);
});


test('file picker reads, parses and binds the report to the active hotel', async () => {
  const fields = { dm_paste: { value: '' }, dm_file: { value: '' } };
  const hotel = { id: 101, name: 'Paris Hotel', city: 'Paris', dom: 'paris.example' };
  const statuses = [];
  const runtime = reportRuntime();
  Object.assign(runtime, {
    H: () => hotel,
    $: id => fields[id] || (fields[id] = { value: '' }),
    t: (x, v) => v ? x.replace('{name}', v.name || '') : x,
    status: x => statuses.push(x), persist: () => {}, dmSum: () => {}, est: () => {}
  });
  const source = [
    appSnippet('function dmFileNormalize(', 'async function dmReadFile'),
    appSnippet('async function dmReadFile(input){', 'function dmApply(){'),
    appSnippet('function dmApply(){', 'function dmClear(){')
  ].join('\n') + '\nglobalThis.dmReadFile=dmReadFile;';
  vm.runInContext(source, runtime);
  const csv = 'Dialog ID,Dialog Name,Number,Percent\n10-01,Hotel spa,238,6%\n10-02,Breakfast requests,200,5%\n10-03,Parking,150,4%';
  const file = { name: 'demand.csv', size: csv.length, text: async () => csv };
  const input = { files: [file], value: 'demand.csv' };
  await runtime.dmReadFile(input);
  assert.equal(input.value, '');
  assert.equal(fields.dm_paste.value, '');
  assert.equal(hotel.demand.hotelId, '101');
  assert.deepEqual(Array.from(hotel.demand.topics, row => row[0]), ['spa', 'food', 'parking']);
  assert.ok(statuses.some(x => x.includes('Guest demand report read')));
});

test('demand report ownership requires the active hotel ID', () => {
  const source = appSnippet('const dmOwn=', 'function rlNote');
  const runtime = runSnippet(`${source}\nglobalThis.dmOwn = dmOwn;`);
  const hotelA = { id: 101, demand: { hotelId: '101', topics: [['spa', 3]] } };
  const hotelB = { id: 202, demand: { hotelId: '101', topics: [['spa', 3]] } };
  const unbound = { id: 303, demand: { topics: [['spa', 3]] } };
  assert.equal(runtime.dmOwn(hotelA), true);
  assert.equal(runtime.dmOwn(hotelB), false);
  assert.equal(runtime.dmOwn(unbound), false);
});

test('saving and removing a report only changes the selected hotel', () => {
  const fields = { dm_paste: { value: reportText }, dm_file: { value: 'sample.csv' } };
  const hotels = [
    { id: 101, name: 'Hotel A', dom: 'a.example' },
    { id: 202, name: 'Hotel B', dom: 'b.example', demand: { hotelId: '202', topics: [['spa', 8]] } }
  ];
  let current = hotels[0];
  const runtime = reportRuntime();
  Object.assign(runtime, {
    H: () => current,
    $: id => fields[id] || (fields[id] = { value: '' }),
    status: () => {}, t: (x, v) => x, persist: () => {}, dmSum: () => {}, est: () => {}
  });
  vm.runInContext(appSnippet('function dmApply(){', 'function dmClear(){'), runtime);
  vm.runInContext(appSnippet('function dmClear(){', 'function dmAddLangs(){'), runtime);
  runtime.dmApply();
  assert.equal(hotels[0].demand.hotelId, '101');
  assert.equal(hotels[1].demand.hotelId, '202');
  current = hotels[0];
  fields.dm_paste.value = '10-01 Spa requests 300 8%\n10-02 Breakfast requests 250 7%\n10-03 Parking 190 5%';
  runtime.dmApply();
  assert.equal(hotels[0].demand.topics[0][1], 300);
  current = hotels[1];
  runtime.dmClear();
  assert.equal('demand' in hotels[1], false);
  assert.equal(hotels[0].demand.hotelId, '101');
});

test('switching hotels reloads the active hotel form and report controls', () => {
  assert.match(inline, /function pick\(e\)\{autoSave\(\),DB\.cur=e\|\|null,persist\(\),hsel\(\),fill\(\),renderAll\(\)\}/);
  assert.match(app, /id="dm_file" type="file" accept="\.txt,\.csv,\.tsv,\.html,\.htm/);
  assert.match(app, /onclick="document\.getElementById\(this\.dataset\.target\)\.click\(\)"/);
  assert.match(inline, /function dmReadFile\(input\)/);
  assert.match(inline, /function dmClear\(\)[^}]*delete e\.demand/);
  assert.match(inline, /hotelId:String\(e\.id\),hotelName:e\.name/);
});

test('local generation reports the backend model and cannot silently fall back', () => {
  assert.match(server, /env\.PROMPT_API_BASE_URL \|\| ''/);
  assert.doesNotMatch(server, /env\.OLLAMA_(?:BASE_URL|MODEL)/);
  assert.match(server, /const actualModel = typeof data\?\.model === 'string'/);
  assert.match(server, /reported=\$\{actualModel\} status=ok/);
  assert.match(inline, /LAST_PROMPT_MODEL=r\.model/);
  assert.match(inline, /model:m\.model\|\|""/);
  assert.match(inline, /o\.mcg&&o\.mcg\.model/);
  const generation = appSnippet('async function mcpGen(', 'const MCG_EN=');
  assert.doesNotMatch(generation, /mcgLocal\(/);
  assert.match(generation, /No template fallback was used/);
  assert.match(inline, /Prompt generation failed: \{e\}/);
});

test('prompt generation and visibility measurement remain separate', () => {
  assert.match(inline, /jf\("\/api\/local\/generate"/);
  assert.match(inline, /await P\[e\]\.ask\(/);
  assert.match(server, /app\.post\('\/api\/local\/generate'/);
});

test('selection, copying, context menu and screenshot are no longer blocked', () => {
  assert.doesNotMatch(inline, /addEventListener\("(?:selectstart|copy|cut|contextmenu|dragstart)"/);
  assert.doesNotMatch(inline, /document\.addEventListener\("keyup",e=>\{if\("PrintScreen"/);
  assert.doesNotMatch(app, /user-select:none|-webkit-user-select:none|filter:blur\(22px\)/);
  assert.match(app, /user-select:text/);
});
