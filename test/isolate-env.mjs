// Imported first by test files that read agent logs: the variables that
// point adapters (or Orca's state reader) at real folders on the machine
// running the tests are cleared, so only each test's temp home is read.
// (An agent running the tests may have them set: Orca starts Claude Code
// with CLAUDE_CONFIG_DIR and ORCA_USER_DATA_PATH, for one.)

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SOURCE_ENV } from './fixtures/sources.mjs';

for (const name of SOURCE_ENV) delete process.env[name];
process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), 'ci-no-orca-'));
