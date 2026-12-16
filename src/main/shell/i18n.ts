/**
 * Strings for main-process UI (tray, widget menu, OS notifications). zh-CN default, en.
 * Pure: no Electron imports.
 */
import type { Locale } from '@shared/types';

const zh = {
  'tray.tooltip': 'Agent Office · 忙碌 {working} · 等你 {waiting} · 空闲 {idle}',
  'tray.header': '忙碌 {working} · 等你 {waiting} · 空闲 {idle}',
  'tray.empty': '办公室里还没有人',
  'tray.more': '还有 {n} 位员工…',
  'tray.showOffice': '显示办公室',
  'tray.widget': '桌面挂件',
  'tray.dispatch': '派活…',
  'tray.quit': '退出 Agent Office',
  'tray.updateReady': '重启以更新到 v{version}',
  'widget.openOffice': '打开办公室',
  'widget.dispatch': '派活…',
  'widget.hide': '隐藏挂件',
  'widget.quit': '退出',
  'notify.waiting.title': '{name} 需要你',
  'notify.waiting.permission': '请求授权：{tool}',
  'notify.waiting.permissionNoTool': '请求你授权一个操作',
  'notify.waiting.question': '有问题想问你',
  'notify.waiting.input': '在等你的输入',
  'notify.waiting.unknown': '需要你处理',
  'notify.finished.title': '{name} 完成了工作',
  'notify.finished.body': '用时 {duration}',
  'notify.finished.bodyTitled': '{title} · 用时 {duration}',
  'notify.coalesced.title': '{n} 位员工有新动态',
  'notify.coalesced.titleWaiting': '{n} 位员工需要你',
  'notify.coalesced.body': '{names}',
  'notify.closeHint.title': 'Agent Office 仍在后台运行',
  'notify.closeHint.body': '窗口已收进托盘。点击托盘图标或按 {shortcut} 重新打开。',
  'duration.seconds': '{s} 秒',
  'duration.minutes': '{m} 分 {s} 秒',
  'duration.hours': '{h} 小时 {m} 分',
  'list.separator': '、'
} as const;

export type ShellStringKey = keyof typeof zh;

const en: Record<ShellStringKey, string> = {
  'tray.tooltip': 'Agent Office · {working} working · {waiting} waiting · {idle} idle',
  'tray.header': '{working} working · {waiting} waiting · {idle} idle',
  'tray.empty': 'Nobody is in the office yet',
  'tray.more': '{n} more…',
  'tray.showOffice': 'Show Office',
  'tray.widget': 'Desktop Widget',
  'tray.dispatch': 'Dispatch Task…',
  'tray.quit': 'Quit Agent Office',
  'tray.updateReady': 'Restart to Update to v{version}',
  'widget.openOffice': 'Open Office',
  'widget.dispatch': 'Dispatch Task…',
  'widget.hide': 'Hide Widget',
  'widget.quit': 'Quit',
  'notify.waiting.title': '{name} needs you',
  'notify.waiting.permission': 'Asks to use {tool}',
  'notify.waiting.permissionNoTool': 'Asks for your permission',
  'notify.waiting.question': 'Has a question for you',
  'notify.waiting.input': 'Is waiting for your input',
  'notify.waiting.unknown': 'Needs your attention',
  'notify.finished.title': '{name} finished',
  'notify.finished.body': 'Took {duration}',
  'notify.finished.bodyTitled': '{title} · took {duration}',
  'notify.coalesced.title': '{n} agents have updates',
  'notify.coalesced.titleWaiting': '{n} agents need you',
  'notify.coalesced.body': '{names}',
  'notify.closeHint.title': 'Agent Office is still running',
  'notify.closeHint.body': 'The window was moved to the tray. Click the tray icon or press {shortcut} to reopen it.',
  'duration.seconds': '{s}s',
  'duration.minutes': '{m}m {s}s',
  'duration.hours': '{h}h {m}m',
  'list.separator': ', '
};

const TABLES: Record<Locale, Record<ShellStringKey, string>> = { 'zh-CN': zh, en };

export function t(locale: Locale, key: ShellStringKey, params?: Record<string, string | number>): string {
  const template = TABLES[locale]?.[key] ?? en[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}

export function formatDuration(totalSeconds: number, locale: Locale): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return t(locale, 'duration.seconds', { s });
  if (s < 3600) return t(locale, 'duration.minutes', { m: Math.floor(s / 60), s: s % 60 });
  return t(locale, 'duration.hours', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

export function joinNames(names: string[], locale: Locale, max = 3): string {
  const shown = names.slice(0, max).join(t(locale, 'list.separator'));
  return names.length > max ? `${shown}…` : shown;
}
