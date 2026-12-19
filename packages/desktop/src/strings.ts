/**
 * The few words the desktop app says outside the web app: the tray, quitting and the page
 * shown when Warsha cannot start. The language follows the computer's.
 */
export type Language = 'en' | 'ar';

export function languageOf(preferred: readonly string[]): Language {
  return preferred[0]?.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

const en = {
  running: 'Warsha is running',
  attached: 'Using the Warsha already running on this computer',
  starting: 'Warsha is starting',
  stopped: 'Warsha is not running',
  projects: (n: number) => (n === 1 ? '1 project' : `${n} projects`),
  agentsWorking: (n: number) => (n === 1 ? '1 agent working' : `${n} agents working`),
  waitingForYou: (n: number) => `${n} waiting for you`,
  asks: (name: string) => `${name} asks`,
  wantsToRun: (name: string) => `${name} wants to run a command`,
  working: (names: string[]) => `${list(names, 'and')} working`,
  stoppedAgent: (name: string, why: string) => `${name} is stopped: ${why}`,
  idle: 'Idle',
  open: 'Open Warsha',
  pairPhone: 'Pair a phone',
  quit: 'Quit Warsha',
  quitDetail: 'Stops every agent on this computer',
  quitAttachedDetail: 'The Warsha it uses keeps running',
  quitTitle: 'Quit Warsha?',
  chooseFolder: 'Choose the project folder',
  chooseFolderButton: 'Use this folder',
  quitBody: (n: number) =>
    `${n === 1 ? '1 agent is' : `${n} agents are`} working. Quitting stops them where they are; each task keeps its last checkpoint and starts again when you open Warsha.`,
  keepWorking: 'Keep working',
  quitAndStop: 'Quit and stop them',
  failedTitle: 'Warsha could not start',
  stoppedTitle: 'Warsha stopped',
  portInUse: (port: number) => `Port ${port} is in use by another program, so the part that runs the agents did not start. Nothing was changed.`,
  portHint: 'Another program may be using it. Use another port, or close that program and try again.',
  notStarted: 'The part that runs the agents did not start. Nothing was changed.',
  exited: 'The part that runs the agents stopped by itself. Agents that were working stopped with it; each task keeps its last checkpoint.',
  logsHint: 'The log files say more.',
  showLogs: 'Show log files',
  anotherPort: 'Use another port',
  tryAgain: 'Try again',
  resetTitle: 'Reset all Warsha data on this computer?',
  resetDetail: (dir: string) =>
    `This removes every project's history, the agents, paired phones and browsers, and the task folders in ${dir}. Work an agent has not merged is lost. Your project folders are not touched. This cannot be undone.`,
  resetConfirm: 'Remove everything',
  resetCancel: 'Cancel',
  resetAttached: 'This window uses a Warsha started some other way. Stop that one first, then reset from here.',
};

const ar: typeof en = {
  running: 'ورشة تعمل',
  attached: 'تستخدم ورشة التي تعمل على هذا الحاسوب',
  starting: 'ورشة تبدأ',
  stopped: 'ورشة لا تعمل',
  projects: (n) => (n === 1 ? 'مشروع واحد' : `${n} مشاريع`),
  agentsWorking: (n) => (n === 1 ? 'وكيل واحد يعمل' : n === 2 ? 'وكيلان يعملان' : `${n} وكلاء يعملون`),
  waitingForYou: (n) => `${n} بانتظارك`,
  asks: (name) => `${name} يسأل`,
  wantsToRun: (name) => `${name} يريد تنفيذ أمر`,
  working: (names) => `${list(names, 'و')} ${names.length === 1 ? 'يعمل' : names.length === 2 ? 'يعملان' : 'يعملون'}`,
  stoppedAgent: (name, why) => `${name} متوقف: ${why}`,
  idle: 'لا عمل',
  open: 'افتح ورشة',
  pairPhone: 'اربط هاتفًا',
  quit: 'أغلق ورشة',
  quitDetail: 'يوقف كل وكيل على هذا الحاسوب',
  quitAttachedDetail: 'تبقى ورشة التي تستخدمها تعمل',
  quitTitle: 'أتغلق ورشة؟',
  chooseFolder: 'اختر مجلد المشروع',
  chooseFolderButton: 'استخدم هذا المجلد',
  quitBody: (n) =>
    `${n === 1 ? 'وكيل واحد يعمل' : n === 2 ? 'وكيلان يعملان' : `${n} وكلاء يعملون`}. الإغلاق يوقفهم حيث هم؛ تحتفظ كل مهمة بآخر نقطة حفظ وتبدأ من جديد حين تفتح ورشة.`,
  keepWorking: 'استمر في العمل',
  quitAndStop: 'أغلق وأوقفهم',
  failedTitle: 'لم تبدأ ورشة',
  stoppedTitle: 'توقفت ورشة',
  portInUse: (port) => `المنفذ ${port} يستخدمه برنامج آخر، فلم يبدأ الجزء الذي يشغّل الوكلاء. لم يتغير شيء.`,
  portHint: 'قد يكون برنامج آخر يستخدمه. استخدم منفذًا آخر، أو أغلق ذلك البرنامج وحاول من جديد.',
  notStarted: 'لم يبدأ الجزء الذي يشغّل الوكلاء. لم يتغير شيء.',
  exited: 'توقف الجزء الذي يشغّل الوكلاء من تلقاء نفسه. توقف معه الوكلاء الذين كانوا يعملون؛ تحتفظ كل مهمة بآخر نقطة حفظ.',
  logsHint: 'ملفات السجل تقول أكثر.',
  showLogs: 'اعرض ملفات السجل',
  anotherPort: 'استخدم منفذًا آخر',
  tryAgain: 'حاول من جديد',
  resetTitle: 'أتمسح كل بيانات ورشة على هذا الحاسوب؟',
  resetDetail: (dir) =>
    `يزيل هذا سجل كل مشروع، والوكلاء، والهواتف والمتصفحات المرتبطة، ومجلدات المهام في ${dir}. يضيع العمل الذي لم يُدمج بعد. لا تُمس مجلدات مشاريعك. لا يمكن التراجع عن هذا.`,
  resetConfirm: 'امسح كل شيء',
  resetCancel: 'إلغاء',
  resetAttached: 'هذه النافذة تستخدم ورشة بدأت بطريقة أخرى. أوقفها أولًا، ثم امسح من هنا.',
};

export type Strings = typeof en;

export function stringsFor(language: Language): Strings {
  return language === 'ar' ? ar : en;
}

function list(names: string[], and: string): string {
  if (names.length <= 1) return names.join('');
  if (and === 'و') return names.slice(0, -1).join('، ') + ` و${names.at(-1)}`;
  return `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`;
}
