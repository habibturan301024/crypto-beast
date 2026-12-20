"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const root = path.join(__dirname, "..");
const statusPath = path.join(root, "server-status.js");
const status = fs.readFileSync(statusPath, "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

test("service worker normalizes non-object push payloads before reading notification fields", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const normalize=worker.indexOf('if(!payload||typeof payload!=="object"||Array.isArray(payload))payload={};');
  const title=worker.indexOf('const title=typeof payload.title==="string"');
  const body=worker.indexOf('const body=typeof payload.body==="string"');
  assert.ok(normalize>=0&&title>normalize&&body>normalize,
    "null, array, and primitive payloads must be normalized before notification fields are read");
  assert.match(worker,/payload\.title\.trim\(\)\.slice\(0,80\)/,
    "notification titles must be bounded to 80 characters");
  assert.match(worker,/typeof text==="string"\?text:""/,
    "non-string fallback data must be normalized to an empty body");
  assert.match(worker,/catch\(_\)\{payload=\{\};\}/,
    "a failed text fallback must leave a safe empty payload instead of aborting the push handler");
  assert.match(worker,/payload\.body\.trim\(\)\.slice\(0,240\)/,
    "notification bodies must be bounded to 240 characters");
  assert.match(worker,/typeof payload\.body==="string"&&payload\.body\.trim\(\)\?payload\.body\.trim\(\)\.slice\(0,240\):"Paper hesapta yeni bir güncelleme var\."/,
    "empty or whitespace-only push bodies must use a readable fallback message");
});

test("service worker activation survives failures while deleting old caches", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(worker,/keys\.filter\(k=>k\.startsWith\("crypto-beast-"\)&&k!==CACHE\)\.map\(k=>caches\.delete\(k\)\.catch\(\(\)=>false\)\)/,
    "an old-cache deletion failure must not prevent clients.claim during activation");
});

test("service worker cache read failures fall back safely", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(worker,/caches\.match\("\.\/index\.html"\)\.catch\(\(\)=>undefined\)\.then\(hit=>hit\|\|Response\.error\(\)\)/,
    "offline navigation must return a safe error response if the cache read itself fails");
  assert.match(worker,/caches\.match\(e\.request\)\.catch\(\(\)=>undefined\)\.then\(hit=>hit\|\|fetch\(e\.request\)/,
    "static asset requests must fall back to network when cache storage cannot be read");
});

test("service worker cache write failures do not create unhandled rejections", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.equal((worker.match(/caches\.open\(CACHE\)\.then\(c=>c\.put\(e\.request,copy\)\)\.catch\(\(\)=>\{\}\)/g)||[]).length,2,
    "navigation and asset cache writes must both absorb storage failures");
});

test("service worker displays push notifications and safely handles notification clicks", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(worker, /self\.addEventListener\("push"/);
  assert.match(worker, /showNotification\(title/);
  assert.match(worker, /self\.addEventListener\("notificationclick"/);
  assert.equal((worker.match(/parsed\.origin===self\.location\.origin/g)||[]).length,2,
    "push and click handlers must independently reject cross-origin destinations");
  assert.match(worker, /const requested=event\.notification\.data&&typeof event\.notification\.data\.url==="string"\?event\.notification\.data\.url:"\.\/"/);
  assert.match(worker, /clients\.matchAll\(\{type:"window",includeUncontrolled:true\}\)/);
  assert.match(worker, /clients\.openWindow\(target\)/);
  assert.match(worker, /existing\.navigate\(target\)\.then\(\(\)=>existing\.focus\(\)\)\.catch\(\(\)=>clients\.openWindow\(target\)\)/,
    "failed navigation of an existing client must fall back to opening the safe notification target");
  assert.match(worker, /\}\)\.catch\(\(\)=>clients\.openWindow\(target\)\)\);/,
    "failed window-client lookup must also fall back to opening the safe notification target");
});

test("dashboard keeps compact, overflow-safe layout on narrow mobile screens", () => {
  assert.match(html, /name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/);
  assert.match(html, /id="remoteBotStatus" role="status" aria-live="polite" aria-atomic="true"/,
    "dynamic bot status must be announced politely to assistive technology");
  assert.match(html, /@media\(max-width:480px\)/);
  assert.match(html, /\.metric strong\{font-size:clamp\(17px,5vw,21px\);overflow-wrap:anywhere\}/);
  assert.match(html, /\.trade-head>b\{white-space:normal;text-align:right\}/);
  assert.match(html, /body\{padding-left:10px;padding-right:10px\}/);
});

test("dashboard monitoring marks future server timestamps as stale", () => {
  assert.match(status,/const age=Date\.now\(\)-lastRun;\s*const fresh=Number\.isFinite\(lastRun\)&&age>=0&&age<=15\*60\*1000;/,
    "future-dated server updates must not be reported as fresh");
});

test("dashboard status refreshes never overlap", () => {
  assert.match(status,/let refreshInFlight=false;\s*async function refresh\(\)\s*\{\s*if\(refreshInFlight\)return;\s*refreshInFlight=true;\s*try\s*\{/,
    "a slow status request must block concurrent interval or visibility refreshes");
  assert.match(status,/finally\s*\{\s*refreshInFlight=false;\s*\}/,
    "refresh lock must always be released after success or failure");
});

test("dashboard status endpoint has a bounded deadline with optional abort support", () => {
  assert.match(status,/controller=typeof AbortController==="function"\?new AbortController\(\):null/,
    "older browser contexts without AbortController must still attempt endpoint fallback");
  assert.match(status,/const deadline=new Promise\(\(_?,reject\)=>\{timeout=setTimeout\(\(\)=>\{timedOut=true;if\(controller\)controller\.abort\(\);reject\(new Error\("İstek zaman aşımına uğradı \(10 saniye\)"\)\);\},10000\);\}\)/,
    "the request must stop blocking refresh after the ten-second deadline even without abort support");
  assert.match(status,/Promise\.race\(\[request,deadline\]\)/,
    "the endpoint response must be bounded by the deadline");
  assert.ok(status.includes("const request=(async()=>{")&&status.includes("const candidate=await response.json();")&&status.includes("return candidate;"),
    "the same deadline must cover response-body parsing and payload validation, not only response headers");
  assert.match(status,/if\(controller\)requestOptions\.signal=controller\.signal/,
    "supported browsers must receive the abort signal");
  assert.match(status,/finally\s*\{\s*if\(timeout!==null\)clearTimeout\(timeout\);\s*\}/,
    "the timeout must be cleared after each endpoint attempt");
});

test("dashboard execution telemetry rejects malformed latency, depth, amounts and fill ratios", () => {
  assert.ok(status.includes('const telemetryNumber=value=>Number.isFinite(value)&&value>=0?String(value):"—"'));
  assert.ok(status.includes('const telemetryMoney=value=>Number.isFinite(value)&&value>=0?money(value):"—"'));
  assert.ok(status.includes('value<=1?(value*100).toFixed(1)+"%":"—"'),
    "fill ratios outside zero-to-one must not be displayed as valid percentages");
  assert.ok(status.includes('Number.isFinite(data.agentDecisions.orderBook.snapshotAgeMs)&&data.agentDecisions.orderBook.snapshotAgeMs>=0')===false,
    "the dashboard must use the guarded telemetry formatter for snapshot age");
  assert.ok(status.includes('telemetryNumber(data.agentDecisions.orderBook.snapshotAgeMs)'));
  assert.ok(status.includes('telemetryMoney(data.agentDecisions.executionFill.filledNotional)'));
});

test("dashboard learning telemetry ignores malformed counters and truthy status strings", () => {
  assert.ok(status.includes('Number.isSafeInteger(value)&&value>=0?value:0'),
    "learning counters must be non-negative safe integers");
  assert.ok(status.includes('Number.isSafeInteger(x.historicalLearning.trainingTrades)&&x.historicalLearning.trainingTrades>=0'),
    "training rows with invalid sample counts must be excluded");
  assert.ok(status.includes('x.regimePerformance.ready===true')&&status.includes('x.regimePerformance.passed===true'),
    "regime readiness and pass status must require explicit booleans");
});

test("dashboard clamps malformed optional open-position accounting inputs", () => {
  assert.ok(status.includes('Number.isFinite(margin)&&margin>0?margin:0'),
    "negative or non-finite margin must not inflate locked margin");
  assert.ok(status.includes('Number.isFinite(rawMark)&&rawMark>0?rawMark:Number(p.entry)'),
    "invalid mark prices must fall back to the validated entry price");
  assert.ok(status.includes('p.estimatedExitCostRate<=1?p.estimatedExitCostRate:0'),
    "exit-cost rates outside the zero-to-one range must not create impossible prices");
  assert.ok(status.includes('Number.isFinite(fee)&&fee>=0?fee:0'),
    "negative or non-finite fees must not inflate floating PnL");
  assert.ok(status.includes('Number.isFinite(funding)?funding:0'),
    "non-finite funding must not poison floating PnL");
});

test("dashboard ignores malformed open-position entries before rendering", () => {
  assert.ok(status.includes('position.side==="LONG"||position.side==="SHORT"'),
    "positions must use a recognized direction");
  assert.ok(status.includes('typeof position.symbol==="string"&&position.symbol.trim()'),
    "positions must include a non-empty symbol");
  assert.ok(status.includes("Number.isFinite(Number(position.entry))&&Number(position.entry)>0")&&status.includes("Number.isFinite(Number(position.qty))&&Number(position.qty)>0"),
    "positions must have finite positive entry and quantity values");
  assert.match(status,/\$\("remoteBotOpen"\)\.textContent=String\(positions\.length\)/,
    "the open-position count must use the same validated rows as the rendered position cards");
});

test("dashboard bounds server-reported errors and ignores non-string entries", () => {
  assert.match(status,/data\.errors\)\?data\.errors\.filter\(error=>typeof error==="string"&&error\.trim\(\)\)\.slice\(0,5\)\.map\(error=>error\.trim\(\)\.slice\(0,160\)\):\[\]/,
    "only non-empty strings should be shown, with at most five messages of 160 characters");
  assert.match(status,/omittedErrorCount\?" · \+"\+omittedErrorCount\+" ek hata":""/,
    "the dashboard should disclose when additional server errors were omitted");
  assert.match(status,/errorSummary\?"red":"muted"/,
    "the status style must reflect the sanitized error summary");
});

test("dashboard status timeout reports a clear diagnostic and preserves other endpoint errors", () => {
  assert.match(status,/timedOut\?new Error\("İstek zaman aşımına uğradı \(10 saniye\)"\):error/,
    "timeout aborts must be distinguishable from ordinary network failures");
  assert.ok(status.includes("const endpointErrors=[];")&&status.includes("endpointErrors.push(lastError);"),
    "each failed source must retain its own diagnostic instead of overwriting the primary failure");
  assert.ok(status.includes("const diagnostics=endpointErrors.map((error,index)=>")&&status.includes("diagnostics||lastError?.message||"),
    "the dashboard must show both endpoint failures when fallback is exhausted");
  assert.match(status,/error\?\.message==="string"&&error\.message\.trim\(\)\?error\.message\.trim\(\)\.slice\(0,160\):"bağlantı hatası"/,
    "endpoint diagnostics must be trimmed and bounded to avoid oversized status messages");
});

test("dashboard accounting panel script parses and is mounted", () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ["--check", statusPath]));
  assert.match(html, /id="accountingReconciliation"/);
  assert.match(status, /function renderAccounting\(data\)/);
  assert.match(status, /renderAccounting\(data\);/);
});

test("dashboard separates legacy records from verified forward evidence", () => {
  assert.match(status, /legacyUnverifiedRecords/);
  assert.match(status, /ileri dönem Spot\/Futures kârlılık kanıtına/);
  assert.match(status, /audit performans örneklemine dahil edilmez/);
});

test("dashboard performance excludes malformed closed-trade records", () => {
  assert.match(status, /function validClosedTrade\(t\)/);
  assert.match(status, /typeof t\.closed===\"string\"/);
  assert.match(status, /typeof t\.net===\"number\" && Number\.isFinite\(t\.net\)/);
  assert.match(status, /history\.filter\(validClosedTrade\)/);
});

test("dashboard forward evidence rejects malformed counts and financial metrics", () => {
  assert.ok(status.includes('const count=value=>Number.isSafeInteger(value)&&value>=0?String(value):"—";'));
  assert.ok(status.includes('const net=value=>Number.isFinite(value)?money(value):"—";'));
  assert.ok(status.includes('const drawdown=value=>Number.isFinite(value)&&value>=0&&value<=1?(value*100).toFixed(2)+"%":"—";'));
  assert.ok(status.includes('Number.isSafeInteger(evidence.minimumTrades)&&evidence.minimumTrades>0'));
  assert.ok(status.includes('Number.isFinite(evidence.elapsedDays)&&evidence.elapsedDays>=0'));
});

test("dashboard strategy comparison metrics fail closed on overflow and invalid ranges", () => {
  assert.ok(status.includes('const strategyMoney=value=>Number.isFinite(value)?money(value):"—";'));
  assert.ok(status.includes('const strategyPercent=value=>Number.isFinite(value)&&value>=0?(value*100).toFixed(2)+"%":"—";'));
  assert.ok(status.includes('const strategyRate=value=>Number.isFinite(value)&&value>=0&&value<=1?(value*100).toFixed(1)+"%":"—";'));
  assert.ok(status.includes('const strategyBps=value=>Number.isFinite(value)&&value>=0?value.toFixed(1)+" bp":"—";'));
  assert.ok(status.includes('(Array.isArray(x.regimes)?x.regimes:[])'));
});

test("dashboard profitability evidence rejects malformed market metrics instead of rendering zeroes", () => {
  assert.ok(status.includes('const evidenceCount=value=>Number.isSafeInteger(value)&&value>=0?String(value):"—";'));
  assert.ok(status.includes('const evidenceNet=value=>Number.isFinite(value)?money(value):"—";'));
  assert.ok(status.includes('const evidenceDrawdown=value=>Number.isFinite(value)&&value>=0&&value<=1?(value*100).toFixed(2)+"%":"—";'));
  assert.ok(status.includes('evidenceCount(proof.audit&&proof.audit.records)'));
});

test("dashboard performance aggregates fail closed on numeric overflow", () => {
  assert.ok(status.includes('const sum=items=>{const total=items.reduce((value,t)=>value+t.net,0);return Number.isFinite(total)?total:null;}'));
  assert.ok(status.includes('const metricMoney=value=>Number.isFinite(value)?money(value):"—";'));
  assert.ok(status.includes('Number.isFinite(s.dd)?(s.dd*100).toFixed(2)+"%":"—"'));
});

test("dashboard rejects closed trades with missing or blank symbols", () => {
  assert.ok(status.includes('typeof t.symbol==="string" && t.symbol.trim().length>0'),
    "closed trades without a usable symbol must not enter performance totals or history rendering");
});

test("dashboard rejects closed trades with malformed gross P/L metrics", () => {
  assert.ok(status.includes('t.gross===undefined || (typeof t.gross==="number" && Number.isFinite(t.gross))'));
});

test("dashboard rejects closed trades with malformed optional cost and return metrics", () => {
  assert.match(status, /t\.fees===undefined/);
  assert.match(status, /t\.executionCosts===undefined/);
  assert.match(status, /t\.fundingPaid===undefined/);
  assert.match(status, /t\.returnPct===undefined/);
});

test("dashboard history list excludes records rejected by performance validation", () => {
  assert.match(status, /const validHistory=history\.filter\(validClosedTrade\)/);
  assert.match(status, /\$\("remoteHistory"\)\.innerHTML=validHistory\.length\?validHistory\.map/);
});

test("dashboard exposes recent audit entries and hash-chain metadata", () => {
  assert.match(status, /Son audit kayıtları/);
  assert.match(status, /data\.auditTrail\.slice\(-5\)/);
  assert.match(status, /SHA-256/);
  assert.match(status, /accountingReconciliation/);
});


test("dashboard accounting totals exclude malformed closed trades", () => {
  assert.ok(status.includes("allHistory.filter(trade=>validClosedTrade(trade)&&trade.kind===kind)"));
});

test("dashboard marks overflowing market accounting aggregates as unavailable", () => {
  assert.ok(status.includes('return Number.isFinite(total)?total:null;'));
  assert.ok(status.includes('const amount=value=>value===null?"—":money(value);'));
  assert.ok(status.includes('amount(net)'));
});

test("dashboard reports Spot and Futures accounting evidence independently", () => {
  assert.match(status, /marketAccounting/);
  assert.ok(status.includes("allHistory.filter(trade=>validClosedTrade(trade)&&trade.kind===kind)"));
  assert.match(status, /allAudit\.filter\(record=>record&&record\.trade&&record\.trade\.kind===kind\)/);
  assert.match(status, /MUHASEBE \/ AUDIT/);
});


test("dashboard exposes paper entry quality gates and block reasons without relaxing trade criteria", () => {
  assert.match(html, /id="entryGateDiagnostics"/);
  assert.match(status, /function renderEntryGateDiagnostics\(data\)/);
  assert.match(status, /qualityPassedMarkets/);
  assert.match(status, /topBlockReasons/);
  assert.match(status, /eşikler düşürülmez ve canlı emir gönderilmez/);
});

test("core validation workflows explicitly use read-only repository permissions", () => {
  for (const file of ["node-tests.yml", "pull-request-validation.yml", "strategy-engine.yml"]) {
    const workflow = fs.readFileSync(path.join(root, ".github", "workflows", file), "utf8");
    assert.match(workflow, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
    assert.doesNotMatch(workflow, /contents:\s*write|pull-requests:\s*write|actions:\s*write/);
  }
});


test("core CI jobs have explicit bounded execution timeouts", () => {
  const expected = [
    ["node-tests.yml", 10],
    ["strategy-engine.yml", 10],
    ["pull-request-validation.yml", 5]
  ];
  for (const [file, minutes] of expected) {
    const workflow = fs.readFileSync(path.join(root, ".github", "workflows", file), "utf8");
    assert.match(workflow, new RegExp("^jobs:\\s*\\n\\s+test:\\s*\\n(?:.*\\n)*?\\s+timeout-minutes:\\s*" + minutes + "\\s*$", "m"),
      file + " must retain its explicit " + minutes + "-minute job timeout");
  }
});

test("core CI workflows pin checkout and Node.js setup actions to immutable v5 commits", () => {
  const expected = [
    ["node-tests.yml", "actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09", "actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444"],
    ["strategy-engine.yml", "actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09", "actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444"],
    ["pull-request-validation.yml", "actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09", "actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444"]
  ];
  for (const [file, checkout, setupNode] of expected) {
    const workflow = fs.readFileSync(path.join(root, ".github", "workflows", file), "utf8");
    assert.equal(workflow.split(checkout).length - 1, 1, file + " must pin checkout v5");
    assert.equal(workflow.split(setupNode).length - 1, 1, file + " must pin setup-node v5");
    assert.doesNotMatch(workflow, /uses:\s*actions\/(?:checkout|setup-node)@v5\b/,
      file + " must not retain floating major-version action tags");
  }
});

test("background paper bot uses a pinned Node.js 20 runtime", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "background-paper-bot.yml"), "utf8");
  const setup = workflow.match(/- name: Set up Node\.js[\s\S]*?(?=\n      - name:|$)/);
  assert.ok(setup, "background paper bot must configure Node.js explicitly");
  assert.match(setup[0], /uses:\s*actions\/setup-node@a0853c24544627f65ddf259abe73b1d18a591444\s+# v5/);
  assert.match(setup[0], /node-version:\s*20\b/);
  assert.ok(workflow.indexOf(setup[0]) < workflow.indexOf("- name: Run paper trading cycle"),
    "Node.js must be configured before the paper cycle runs");
});

test("background paper bot serializes state updates without cancelling an active cycle", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "background-paper-bot.yml"), "utf8");
  assert.match(workflow, /^concurrency:\s*\n\s+group:\s*crypto-beast-background-paper\s*\n\s+cancel-in-progress:\s*false\s*$/m);
});

test("background paper bot keeps write credentials only in the persistent state checkout", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "background-paper-bot.yml"), "utf8");
  const applicationCheckout = workflow.match(/- name: Checkout application[\s\S]*?(?=\n      - name:|$)/);
  const stateCheckout = workflow.match(/- name: Checkout persistent paper state[\s\S]*?(?=\n      - name:|$)/);
  assert.ok(applicationCheckout, "application checkout step must exist");
  assert.ok(stateCheckout, "persistent state checkout step must exist");
  assert.match(applicationCheckout[0], /persist-credentials:\s*false/);
  assert.match(stateCheckout[0], /persist-credentials:\s*false/);
  const saveStep = workflow.match(/- name: Save paper state[\s\S]*?(?=\n      - name:|$)/);
  assert.ok(saveStep, "state save step must exist");
  assert.match(saveStep[0], /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  assert.match(saveStep[0], /git -c http\.extraheader=.*push origin HEAD:refs\/heads\/bot-state/);
  assert.match(workflow, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.match(workflow, /^jobs:\s*\n\s+paper-bot:\s*\n(?:.*\n)*?\s+permissions:\s*\n\s+contents:\s*write\s*$/m);
  assert.match(workflow, /git -c http\.extraheader=.*push origin HEAD:refs\/heads\/bot-state/);
  assert.doesNotMatch(workflow, /git push origin (?:main|HEAD:refs\/heads\/main)\b/);
  assert.match(workflow, /if:\s*github\.repository\s*==\s*['"]habibturan301024\/crypto-beast['"]\s*&&\s*github\.ref\s*==\s*['"]refs\/heads\/main['"]/);
  assert.equal(workflow.split("actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09").length - 1, 2,
    "both background bot checkouts must pin the reviewed immutable actions/checkout v5 commit");
});

test("PWA manifest icon exists, is an SVG, and is included in the offline app shell", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0, "manifest must declare an app icon");
  for (const icon of manifest.icons) {
    assert.equal(typeof icon.src, "string");
    assert.equal(icon.type, "image/svg+xml");
    const iconPath = path.resolve(root, icon.src);
    assert.ok(iconPath.startsWith(root + path.sep), "icon path must remain inside the app root");
    assert.ok(fs.existsSync(iconPath), "declared app icon must exist");
    const svg = fs.readFileSync(iconPath, "utf8");
    assert.match(svg, /^<svg\s/);
    assert.match(svg, /viewBox="0 0 512 512"/);
    assert.ok(worker.includes(JSON.stringify(icon.src)), "offline precache must include the declared app icon");
  }
});

test("PWA service worker cache version advances when the app shell changes", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(worker, /^const CACHE="crypto-beast-v58";/);
  for (const asset of ["./", "./index.html", "./server-status.js", "./manifest.webmanifest", "./icon.svg"]) {
    assert.ok(worker.includes(JSON.stringify(asset)), "offline app shell must precache " + asset);
  }
  assert.match(worker, /keys\.filter\(k=>k\.startsWith\("crypto-beast-"\)&&k!==CACHE\)/,
    "activation must remove older application cache versions");
});

test("PWA service worker bypasses HTTP range requests to protect cached full assets", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const fetchHandler = worker.match(/self\.addEventListener\("fetch",e=>\{([\s\S]*?)\n\}\);/);
  assert.ok(fetchHandler, "service worker fetch handler must exist");
  const guard = fetchHandler[1].indexOf('e.request.headers.has("range")');
  const responseHandling = fetchHandler[1].indexOf("e.respondWith(");
  assert.ok(guard >= 0, "partial-content requests must be excluded from the cache strategy");
  assert.ok(responseHandling > guard, "range requests must return before any cache or network response handling");
  assert.match(fetchHandler[1], /e\.request\.method!=="GET"\|\|e\.request\.headers\.has\("range"\)/);
});

test("PWA service worker registration is limited to secure contexts", () => {
  assert.ok(html.includes('"serviceWorker" in navigator && isSecureContext'));
  assert.match(html, /navigator\.serviceWorker\.register\("\.\/sw\.js"\)\.catch\(error=>console\.warn\("Service worker registration failed:",error\)\)/,
    "registration failures must be visible in the console for PWA diagnostics");
  assert.ok(!html.includes('location.protocol.startsWith("http")'),
    "an HTTP URL alone must not be treated as a secure context");
});

test("PWA document theme color matches the installed app manifest", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  const theme = html.match(/<meta\s+name="theme-color"\s+content="([^"]+)"/i);
  assert.ok(theme, "document must declare a browser theme color");
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i, "manifest theme color must be a six-digit hex color");
  assert.equal(theme[1].toLowerCase(), manifest.theme_color.toLowerCase(),
    "browser chrome and installed PWA should use the same theme color");
});

test("PWA manifest declares a stable application identity within its scope", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.id, "./");
  const scope = new URL(manifest.scope, "https://crypto-beast.example/app/");
  const identity = new URL(manifest.id, "https://crypto-beast.example/app/");
  const start = new URL(manifest.start_url, "https://crypto-beast.example/app/");
  assert.equal(identity.origin, scope.origin);
  assert.ok(identity.pathname.startsWith(scope.pathname), "application identity must remain inside its declared scope");
  assert.ok(start.pathname.startsWith(scope.pathname), "start URL must remain inside its declared scope");
  assert.equal(manifest.display, "standalone");
});

test("service worker prefers fresh navigation responses and uses the app shell only offline", () => {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const navigation = worker.match(/if\(e\.request\.mode==="navigate"\)\{([\s\S]*?)\n \}/);
  assert.ok(navigation, "navigation requests must have a dedicated network-first path");
  assert.ok(navigation[1].indexOf("fetch(e.request)") < navigation[1].indexOf('caches.match("./index.html")'),
    "online navigation must try the network before the offline shell");
  assert.match(navigation[1], /catch\(\(\)=>caches\.match\("\.\/index\.html"\)\.catch\(\(\)=>undefined\)/,
    "offline shell lookup failures must resolve to a safe fallback");
  assert.match(worker, /caches\.match\(e\.request\)\.catch\(\(\)=>undefined\)\.then\(hit=>hit\|\|fetch\(e\.request\)/,
    "static same-origin assets should retain cache-first behavior");
  assert.doesNotMatch(worker, /catch\(\(\)=>caches\.match\("\.\/index\.html"\)\)\);\n\}\);/);
});
