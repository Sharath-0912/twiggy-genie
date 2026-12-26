// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import fs from 'node:fs';
import path from 'node:path';

const emptyState = () => ({
  users: [],
  sessions: [],
  carts: {},
  orders: [],
  confirmations: {},
  agentSessions: {}
});

/**
 * Small durable store for the take-home/demo deployment.
 *
 * The catalog itself is seeded from data/*.json and kept in memory. User-owned
 * state is written atomically to DATA_FILE. The domain layer only talks to this
 * class, so replacing it with Postgres is a contained change (see
 * ARCHITECTURE.md for the production schema).
 */
export class Store {
  constructor(dataFile) {
    this.dataFile = dataFile;
    this.state = emptyState();
    if (dataFile && dataFile !== ':memory:' && fs.existsSync(dataFile)) {
      const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      this.state = { ...emptyState(), ...parsed };
    }
  }

  save() {
    if (!this.dataFile || this.dataFile === ':memory:') return;
    fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
    const tmp = `${this.dataFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.dataFile);
  }

  reset() {
    this.state = emptyState();
    this.save();
  }
}
