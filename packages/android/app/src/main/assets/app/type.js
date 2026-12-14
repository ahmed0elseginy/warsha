// Typing the address: first the app reads the computer's certificate and shows its
// fingerprint; pairing waits until the owner says it matches the one under Devices.
'use strict';

const form = document.getElementById('form');
const address = document.getElementById('address');
const code = document.getElementById('code');
const button = document.getElementById('go');
const checked = document.getElementById('checked');
let fingerprint = null;

const show = (result) => {
  fingerprint = result.fingerprint;
  address.value = result.address;
  if (result.code) code.value = result.code;
  document.getElementById('fp').textContent = result.spaced;
  checked.hidden = false;
  button.textContent = say('matches');
};

// Changing the address means checking again.
address.addEventListener('input', () => {
  fingerprint = null;
  checked.hidden = true;
  button.textContent = say('check');
});

if (location.hash === '#checked') {
  try {
    show(JSON.parse(sessionStorage.getItem('warsha.checked')));
  } catch {
    // Nothing usable was kept; the form starts empty.
  }
  sessionStorage.removeItem('warsha.checked');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  document.getElementById('error').hidden = true;
  button.disabled = true;
  const result = fingerprint ? await ask('pair', address.value, code.value, fingerprint) : await ask('inspect', address.value);
  button.disabled = false;
  if (result.error) showError(result.error);
  else if (result.fingerprint) show(result);
});
