// The computer did not answer: what the app knows about it, and what to do next.
'use strict';
(async () => {
  const { computer } = await ask('state');
  const name = computer?.name || say('your_computer');
  document.getElementById('title').textContent = say('away_title', { name });
  document.getElementById('address').textContent = computer?.address ?? '';
  const when = computer?.lastReached ? new Date(computer.lastReached) : null;
  const time = when?.toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' });
  document.getElementById('last').textContent = !when ? say('never') : when.toDateString() === new Date().toDateString() ? say('today', { time }) : when.toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' });
})();
document.getElementById('retry').onclick = () => ask('retry');
document.getElementById('another').onclick = () => ask('another');
