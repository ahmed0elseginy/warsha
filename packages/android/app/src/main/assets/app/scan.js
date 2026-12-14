// Reads the pairing code with the camera, then hands the link to the app, which checks
// the computer's certificate against the fingerprint in it before anything is opened.
'use strict';

(async () => {
  const video = document.getElementById('video');
  const note = document.getElementById('note');
  const fail = (key) => {
    note.textContent = say(key);
  };
  if (!('BarcodeDetector' in window)) return fail('no_reader');
  let detector;
  try {
    detector = new BarcodeDetector({ formats: ['qr_code'] });
  } catch {
    return fail('no_reader');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch {
    return fail('no_camera');
  }
  video.srcObject = stream;
  await video.play();
  const stop = () => stream.getTracks().forEach((track) => track.stop());
  addEventListener('pagehide', stop);
  let busy = false;
  const look = async () => {
    if (!busy && video.readyState >= 2) {
      busy = true;
      try {
        const found = await detector.detect(video);
        const text = found.find((code) => /#pair=/.test(code.rawValue))?.rawValue;
        if (text) {
          const result = await ask('link', text);
          if (result.error) showError(result.error);
          else if (result.relay) {
            // Through a relay: compare its address with the one under Devices first.
            stop();
            sessionStorage.setItem('warsha.checked', JSON.stringify(result));
            return go('type.html#relay');
          } else if (result.fingerprint) {
            // An older code without a fingerprint: compare it by eye on the next screen.
            stop();
            sessionStorage.setItem('warsha.checked', JSON.stringify(result));
            return go('type.html#checked');
          } else return stop();
        }
      } catch {
        // A frame that cannot be read is skipped.
      }
      busy = false;
    }
    setTimeout(look, 250);
  };
  look();
})();
