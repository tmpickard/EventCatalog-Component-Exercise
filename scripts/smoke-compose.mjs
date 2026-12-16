import { execFileSync } from 'node:child_process';

const frontendURL = process.env.FRONTEND_URL ?? 'http://127.0.0.1:8080';
const timeoutMs = 60_000;
const intervalMs = 1_000;

function checkBackend(path) {
  try {
    execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'backend',
        'node',
        '-e',
        `fetch('http://127.0.0.1:3001${path}').then((r) => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))`,
      ],
      { stdio: 'ignore', timeout: 5_000 },
    );
    return true;
  } catch {
    return false;
  }
}

async function checkFrontend() {
  const homepage = await fetch(frontendURL, { signal: AbortSignal.timeout(3_000) });
  if (!homepage.ok) throw new Error(`Frontend homepage returned HTTP ${homepage.status}.`);

  const apiResponse = await fetch(new URL('/api/events', frontendURL), {
    signal: AbortSignal.timeout(3_000),
  });
  if (!apiResponse.ok) throw new Error(`Frontend API proxy returned HTTP ${apiResponse.status}.`);
  const payload = await apiResponse.json();
  if (!Array.isArray(payload.data)) {
    throw new Error('Frontend API proxy did not return an event collection.');
  }
}

async function waitForStack() {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'Backend health checks have not passed.';
  while (Date.now() < deadline) {
    try {
      if (!checkBackend('/health/live')) throw new Error('Backend liveness check failed.');
      if (!checkBackend('/health/ready')) throw new Error('Backend readiness check failed.');
      await checkFrontend();
      console.log('Compose smoke checks passed: backend live and ready, frontend and API proxy reachable.');
      return;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  throw new Error(`Compose stack did not become ready within ${timeoutMs / 1000}s: ${lastError}`);
}

execFileSync('docker', ['compose', 'wait', 'migrations'], { stdio: 'inherit', timeout: timeoutMs });
await waitForStack();
