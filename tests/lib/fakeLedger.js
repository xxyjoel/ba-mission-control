// tests/lib/fakeLedger.js — 0520: a stand-in for server/costLedger.mjs in App
// tests. Every reply it knows is stamped "now", so today's and this week's
// totals are both `spent`. Never reads ~/.claude.
import { EventEmitter } from 'node:events';

export class FakeLedger extends EventEmitter {
  constructor({ spent = 0, ready = true, sessions = {} } = {}) {
    super();
    this.spent = spent;
    this.ready = ready;
    this.sessions = sessions;
    this.since = null;
    this.version = 0;
  }
  setSince(ms) { this.since = ms; }
  start() {}
  stop() {}
  refresh() { return Promise.resolve(false); }
  total(t0 = -Infinity, t1 = Infinity) { const now = Date.now(); return now >= t0 && now < t1 ? this.spent : 0; }
  between(t0, t1) { return this.total(t0, t1); }
  sessionSummary(id) {
    return this.sessions[id] || { usd: 0, advisorUsd: 0, messages: 0, byModel: {}, tokIn: 0, tokOut: 0, tokCacheRead: 0 };
  }
  // Test helper: change the spend and tell the App.
  set(spent) { this.spent = spent; this.version++; this.emit('change'); }
  becomeReady() { this.ready = true; this.emit('ready'); this.emit('change'); }
}
