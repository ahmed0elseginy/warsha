// The desktop app's own pages. Everything shown comes from the main process; nothing here
// decides anything.
const desktop = window.warshaDesktop;
const $ = (id) => document.getElementById(id);
const view = new URLSearchParams(location.search).get('view');

function busy(button, run) {
  button.addEventListener('click', async () => {
    document.querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      await run();
    } finally {
      document.querySelectorAll('button').forEach((b) => (b.disabled = false));
    }
  });
}

async function main() {
  const page = await desktop.page();
  const w = page.words;
  document.documentElement.lang = page.language;
  document.documentElement.dir = page.language === 'ar' ? 'rtl' : 'ltr';

  if (view === 'failure' && page.failure) {
    $('failure').hidden = false;
    document.title = page.failure.title;
    $('f-title').textContent = page.failure.title;
    $('f-message').textContent = page.failure.message;
    $('f-detail').textContent = page.failure.detail;
    $('f-hint').textContent = page.failure.portInUse ? w.portHint : w.logsHint;
    $('f-logs').textContent = w.showLogs;
    $('f-retry').textContent = w.tryAgain;
    $('f-port').textContent = w.anotherPort;
    $('f-port').hidden = !page.failure.portInUse;
    busy($('f-logs'), () => desktop.showLogs());
    busy($('f-retry'), () => desktop.retry());
    busy($('f-port'), () => desktop.anotherPort());
  }

  if (view === 'quit') {
    document.body.classList.add('quit');
    $('quit').hidden = false;
    document.title = w.quitTitle;
    $('q-title').textContent = w.quitTitle;
    $('q-body').textContent = w.quitBody;
    for (const agent of page.working) {
      const row = document.createElement('div');
      row.className = 'li';
      const dot = document.createElement('span');
      dot.className = 'scr working';
      const text = document.createElement('span');
      text.className = 'grow';
      text.textContent = agent.name;
      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = agent.detail;
      text.append(sub);
      row.append(dot, text);
      $('q-list').append(row);
    }
    $('q-keep').textContent = w.keepWorking;
    $('q-quit').textContent = w.quitAndStop;
    busy($('q-keep'), () => desktop.cancelQuit());
    busy($('q-quit'), () => desktop.confirmQuit());
  }
}

void main();
