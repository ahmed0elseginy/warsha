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

let relayLink = null;

// After phone.js has put in the words, so its pass does not undo these changes.
document.addEventListener('DOMContentLoaded', () => {
  if (location.hash === '#relay') {
    try {
      const result = JSON.parse(sessionStorage.getItem('warsha.checked'));
      relayLink = result.link;
      // Nothing to type: the code carries it all. Only the relay's address is to compare.
      document.getElementById('relay-address').textContent = result.relay;
      document.getElementById('relay').hidden = false;
      for (const field of document.querySelectorAll('.lab')) field.hidden = true;
      for (const input of form.querySelectorAll('input')) input.required = false;
      document.querySelector('[data-say="type_title"]').textContent = say('relay_title');
      document.querySelector('[data-say="type_note"]').textContent = say('relay_note');
      button.textContent = say('matches');
    } catch {
      // Nothing usable was kept; the form starts empty.
    }
    sessionStorage.removeItem('warsha.checked');
  }

  if (location.hash === '#checked') {
    try {
      show(JSON.parse(sessionStorage.getItem('warsha.checked')));
    } catch {
      // Nothing usable was kept; the form starts empty.
    }
    sessionStorage.removeItem('warsha.checked');
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  document.getElementById('error').hidden = true;
  button.disabled = true;
  const result = relayLink ? await ask('pairRelay', relayLink) : fingerprint ? await ask('pair', address.value, code.value, fingerprint) : await ask('inspect', address.value);
  button.disabled = false;
  if (result.error) showError(result.error);
  else if (result.fingerprint) show(result);
});
