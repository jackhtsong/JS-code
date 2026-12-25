#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const CACHE_DIR = path.join(REPO_ROOT, '.verification-cache');
const TLC_VERSION = '1.7.4';
const TLC_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLC_VERSION}/tla2tools.jar`;
const TLC_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
const CACHED_JAR = path.join(CACHE_DIR, `tla2tools-${TLC_VERSION}.jar`);

function findJava() {
  if (process.env.JAVA) {
    return process.env.JAVA;
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, 'java');
    if (fs.existsSync(candidate) && candidate !== '/usr/bin/java') {
      return candidate;
    }
  }
  if (process.platform === 'darwin') {
    const jvmDir = '/Library/Java/JavaVirtualMachines';
    if (fs.existsSync(jvmDir)) {
      const entries = fs
        .readdirSync(jvmDir)
        .filter((name) => !name.startsWith('.'))
        .sort()
        .reverse();
      for (const entry of entries) {
        const candidate = path.join(jvmDir, entry, 'Contents', 'Home', 'bin', 'java');
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  return 'java';
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

async function ensureTla2Tools() {
  if (process.env.TLA2TOOLS) {
    if (!fs.existsSync(process.env.TLA2TOOLS)) {
      throw new Error(`TLA2TOOLS file does not exist: ${process.env.TLA2TOOLS}`);
    }
    return process.env.TLA2TOOLS;
  }

  if (fs.existsSync(CACHED_JAR)) {
    const digest = sha256File(CACHED_JAR);
    if (digest === TLC_SHA256) {
      return CACHED_JAR;
    }
    throw new Error(
      `Checksum mismatch for ${CACHED_JAR}: expected ${TLC_SHA256}, got ${digest}. Delete it and rerun.`
    );
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tmpJar = `${CACHED_JAR}.${process.pid}.tmp`;
  try {
    console.log(`Downloading tla2tools.jar v${TLC_VERSION} to ${CACHED_JAR}...`);
    const res = await fetch(TLC_URL);
    if (!res.ok) {
      throw new Error(`Failed to download ${TLC_URL}: HTTP ${res.status} ${res.statusText}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const digest = createHash('sha256').update(buf).digest('hex');
    if (digest !== TLC_SHA256) {
      throw new Error(`Downloaded tla2tools.jar checksum mismatch: expected ${TLC_SHA256}, got ${digest}`);
    }
    fs.writeFileSync(tmpJar, buf);
    fs.renameSync(tmpJar, CACHED_JAR);
    return CACHED_JAR;
  } catch (err) {
    fs.rmSync(tmpJar, { force: true });
    throw err;
  }
}

function parseArgs(argv) {
  let configPath = path.join(SCRIPT_DIR, 'ChatLifecycle.cfg');
  let specPath = path.join(SCRIPT_DIR, 'ChatLifecycle.tla');
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config' && argv[i + 1]) {
      configPath = path.resolve(argv[++i]);
    } else if (arg.startsWith('--config=')) {
      configPath = path.resolve(arg.slice('--config='.length));
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 0) {
    specPath = path.resolve(positional[0]);
  }
  return { specPath, configPath };
}

async function main() {
  const { specPath, configPath } = parseArgs(process.argv.slice(2));
  const javaBin = findJava();
  const jarPath = await ensureTla2Tools();
  const metaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-tlc-'));

  try {
    const exitCode = await new Promise((resolve, reject) => {
      const child = spawn(
        javaBin,
        [
          '-XX:+UseParallelGC',
          '-cp',
          jarPath,
          'tlc2.TLC',
          '-workers',
          '1',
          '-fp',
          '0',
          '-lncheck',
          'final',
          '-metadir',
          metaDir,
          '-config',
          configPath,
          specPath,
        ],
        {
          cwd: path.dirname(specPath),
          stdio: 'inherit',
        }
      );
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? 2));
    });
    process.exitCode = exitCode;
  } finally {
    fs.rmSync(metaDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
});
