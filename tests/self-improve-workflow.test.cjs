"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("scheduled SELF-IMPROVE reads persistent paper state without write permissions", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/self-improve-research.yml"), "utf8");
  assert.match(workflow, /cron: "17 \*\/6 \* \* \*"/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /ref: bot-state[\s\S]*path: state[\s\S]*persist-credentials: false/);
  assert.match(workflow, /node app\/server\/self-improve\.cjs state\/bot-state\.json/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.doesNotMatch(workflow, /contents: write|git push|bot-state\.json.*>>/);
  assert.match(workflow, /live orders: \*\*disabled\*\*/i);
});
