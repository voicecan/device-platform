import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyDeployment } from '../src/deployment-visibility.js';

test('loopback is a local deployment whatever the profile says', () => {
  assert.equal(classifyDeployment('http://127.0.0.1:8787', 'development').reach, 'local');
  assert.equal(classifyDeployment('http://localhost:8787', 'development').reach, 'local');
  assert.equal(classifyDeployment('http://[::1]:8787', 'development').reach, 'local');
});

test('private addresses are intranet, never public', () => {
  for (const url of ['http://192.168.1.10:8787', 'https://10.0.0.5', 'http://172.20.1.2:8787', 'https://[fe80::1]']) {
    assert.equal(classifyDeployment(url, 'intranet').reach, 'intranet', url);
  }
});

test('plain HTTP hostnames stay intranet: a public address requires TLS', () => {
  assert.equal(classifyDeployment('http://device.example.com', 'intranet').reach, 'intranet');
});

test('an https hostname is the only public shape', () => {
  const publicDeployment = classifyDeployment('https://voicecan.example.com', 'production');
  assert.equal(publicDeployment.reach, 'public');
  assert.equal(publicDeployment.secure, true);
});
