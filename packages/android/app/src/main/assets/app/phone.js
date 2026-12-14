// The app's own screens: words in English and Arabic, and the line to the app's code.
'use strict';

const WORDS = {
  en: {
    connect_title: 'Connect to your computer',
    connect_note: 'Warsha runs on your computer. This app opens it from your phone, at home or through your relay.',
    step1: '1. On the computer', step1_sub: 'Open Devices, then Pair a phone, step 2',
    step2: '2. On this phone', step2_sub: 'Scan the code it shows',
    scan: 'Scan the code', type_instead: 'Type the address instead',
    point: 'Point at the code',
    point_note: 'It is under Devices, Pair a phone, step 2. The code carries the computer’s fingerprint, so the phone checks it for you.',
    cancel: 'Cancel', type_it: 'Type it instead',
    no_camera: 'The camera could not be opened. Allow it in the phone’s settings, or type the address instead.',
    no_reader: 'This phone cannot read codes here. Type the address instead.',
    type_title: 'Type the address', type_note: 'Use this when the camera cannot read the code.',
    address: 'Address', code: 'Pairing code', check: 'Check the computer',
    fp_shown: 'Fingerprint shown by this computer',
    fp_match: 'Does it match the one under Devices?', fp_match_sub: 'Pair only if every pair of characters is the same',
    matches: 'It matches, pair',
    relay_title: 'Check the relay', relay_note: 'This code opens your computer through a relay. Pair only if it is your relay.',
    relay_shown: 'Relay in this code', relay_match: 'Is it the one under Devices, From anywhere?', relay_match_sub: 'On the computer, the address in the From anywhere row',
    away_title: '{name} cannot be reached',
    away_note: 'The computer may be asleep, or this phone left its Wi-Fi and no relay is set. Agents keep working on the computer.',
    last: 'Last reached', never: 'Not yet', today: 'Today {time}', retry: 'Try again', another: 'Connect another computer',
    your_computer: 'Your computer',
    old_title: 'Update Android System WebView',
    old_note: 'This phone’s WebView is too old for Warsha. Update Android System WebView from the store, then open Warsha again.',
    errors: {
      not_warsha: 'That is not a Warsha pairing code. On the computer, open Devices and use the code in Pair a phone, step 2.',
      mismatch: 'The computer’s certificate does not match the code. Nothing was paired. Make a new code on the computer and try again.',
      unreachable: 'The computer did not answer. Check that the phone is on the same Wi-Fi and that Phones on this Wi-Fi is on under Devices.',
      bad_code: 'The pairing code looks wrong. It is the code under Pair a phone on the computer.',
      bad_request: 'Something went wrong. Try again.',
    },
  },
  ar: {
    connect_title: 'اتصل بحاسوبك',
    connect_note: 'تعمل ورشة على حاسوبك. يفتحها هذا التطبيق من هاتفك، في البيت أو عبر المرحّل.',
    step1: '١. على الحاسوب', step1_sub: 'افتح الأجهزة، ثم «اقرن هاتفًا»، الخطوة ٢',
    step2: '٢. على هذا الهاتف', step2_sub: 'امسح الرمز الظاهر',
    scan: 'امسح الرمز', type_instead: 'اكتب العنوان بدلًا من ذلك',
    point: 'وجّه الكاميرا إلى الرمز',
    point_note: 'تجده في الأجهزة، «اقرن هاتفًا»، الخطوة ٢. يحمل الرمز بصمة الحاسوب، فيتحقق منها الهاتف عنك.',
    cancel: 'إلغاء', type_it: 'اكتبه بدلًا من ذلك',
    no_camera: 'تعذّر فتح الكاميرا. اسمح بها من إعدادات الهاتف، أو اكتب العنوان بدلًا من ذلك.',
    no_reader: 'لا يستطيع هذا الهاتف قراءة الرموز هنا. اكتب العنوان بدلًا من ذلك.',
    type_title: 'اكتب العنوان', type_note: 'استخدم هذا حين لا تقرأ الكاميرا الرمز.',
    address: 'العنوان', code: 'رمز الاقتران', check: 'تحقّق من الحاسوب',
    fp_shown: 'البصمة التي يعرضها هذا الحاسوب',
    fp_match: 'هل تطابق البصمة في صفحة الأجهزة؟', fp_match_sub: 'لا تقرن إلا إذا تطابق كل زوج من الحروف',
    matches: 'تتطابق، اقرن',
    relay_title: 'تحقّق من المرحّل', relay_note: 'يفتح هذا الرمز حاسوبك عبر مرحّل. لا تقرن إلا إذا كان مرحّلك.',
    relay_shown: 'المرحّل في هذا الرمز', relay_match: 'هل هو نفسه في الأجهزة، «من أي مكان»؟', relay_match_sub: 'على الحاسوب، العنوان في سطر «من أي مكان»',
    away_title: 'تعذّر الوصول إلى {name}',
    away_note: 'ربما الحاسوب نائم، أو غادر هذا الهاتف شبكة الواي فاي ولا مرحّل مضبوط. يواصل الوكلاء العمل على الحاسوب.',
    last: 'آخر اتصال', never: 'لم يحدث بعد', today: 'اليوم {time}', retry: 'حاول مجددًا', another: 'اتصل بحاسوب آخر',
    your_computer: 'حاسوبك',
    old_title: 'حدّث Android System WebView',
    old_note: 'نسخة WebView على هذا الهاتف قديمة على ورشة. حدّث Android System WebView من المتجر، ثم افتح ورشة مجددًا.',
    errors: {
      not_warsha: 'هذا ليس رمز اقتران من ورشة. افتح الأجهزة على الحاسوب واستخدم رمز «اقرن هاتفًا»، الخطوة ٢.',
      mismatch: 'شهادة الحاسوب لا تطابق الرمز. لم يُقرن شيء. اصنع رمزًا جديدًا على الحاسوب وحاول مجددًا.',
      unreachable: 'لم يجب الحاسوب. تأكد أن الهاتف على شبكة الواي فاي نفسها وأن «الهواتف على هذه الشبكة» مفعّل في الأجهزة.',
      bad_code: 'يبدو رمز الاقتران خاطئًا. هو الرمز تحت «اقرن هاتفًا» على الحاسوب.',
      bad_request: 'حدث خطأ. حاول مجددًا.',
    },
  },
};

const lang = (navigator.language || 'en').toLowerCase().startsWith('ar') ? 'ar' : 'en';
const words = WORDS[lang];
document.documentElement.lang = lang;
document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';

function say(key, vars) {
  let text = key.split('.').reduce((o, k) => (o ? o[k] : undefined), words) ?? key;
  for (const [k, v] of Object.entries(vars || {})) text = text.replace(`{${k}}`, v);
  return text;
}

/** Fills every [data-say] element with its words. */
function sayAll() {
  for (const el of document.querySelectorAll('[data-say]')) el.textContent = say(el.dataset.say);
}

const waiting = new Map();
let next = 0;
if (window.WarshaPhone) {
  WarshaPhone.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const done = waiting.get(message.id);
    waiting.delete(message.id);
    if (done) done(message.result);
  };
}

/** Asks the app for something; resolves with its answer. */
function ask(method, ...args) {
  return new Promise((resolve) => {
    const id = String(++next);
    waiting.set(id, resolve);
    WarshaPhone.postMessage(JSON.stringify({ id, method, args }));
  });
}

function go(page) {
  location.href = page;
}

/** Shows an error from the app in the page's error line. */
function showError(code) {
  const line = document.getElementById('error');
  line.textContent = say(`errors.${code}`);
  line.hidden = false;
}

document.addEventListener('DOMContentLoaded', sayAll);
