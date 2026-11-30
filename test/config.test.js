import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAccounts } from '../src/config.js';

test('without EXTRA_ACCOUNTS only the main number exists, using the plain variables', () => {
  const accounts = buildAccounts({
    ALLOWED_GROUP_JIDS: '1@g.us, 2@g.us',
    PAIRING_PHONE: '+90 555 123 45 67',
  });
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].name, 'ana');
  assert.equal(accounts[0].authDir, 'auth_info');
  assert.deepEqual(accounts[0].allowedGroupJids, ['1@g.us', '2@g.us']);
  assert.equal(accounts[0].pairingPhone, '905551234567');
});

test('extra numbers read prefixed variables and keep their session in a subfolder', () => {
  const accounts = buildAccounts({
    ALLOWED_GROUP_JIDS: 'main@g.us',
    EXTRA_ACCOUNTS: 'arkadas, Kuzen-2',
    ARKADAS_ALLOWED_GROUP_JIDS: 'friend@g.us',
    ARKADAS_PAIRING_PHONE: '905550000000',
    KUZEN_2_ALLOWED_USER_JIDS: 'x@s.whatsapp.net',
  });
  assert.deepEqual(
    accounts.map((a) => [a.name, a.authDir, a.envPrefix]),
    [
      ['ana', 'auth_info', ''],
      ['arkadas', 'auth_info/arkadas', 'ARKADAS_'],
      ['kuzen-2', 'auth_info/kuzen-2', 'KUZEN_2_'],
    ],
  );
  // The friend's number must not inherit the main number's groups.
  assert.deepEqual(accounts[1].allowedGroupJids, ['friend@g.us']);
  assert.equal(accounts[1].pairingPhone, '905550000000');
  assert.deepEqual(accounts[2].allowedUserJids, ['x@s.whatsapp.net']);
});

test('invalid or clashing account names are rejected / deduplicated', () => {
  assert.throws(() => buildAccounts({ EXTRA_ACCOUNTS: '../evil' }), /geçersiz isim/);
  assert.throws(() => buildAccounts({ EXTRA_ACCOUNTS: 'ana' }), /geçersiz isim/);
  assert.equal(buildAccounts({ EXTRA_ACCOUNTS: 'arkadas,ARKADAS' }).length, 2);
});
