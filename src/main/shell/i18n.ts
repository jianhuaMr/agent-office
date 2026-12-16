/**
 * Strings for main-process UI (tray, widget menu, OS notifications). zh-CN default, en.
 * Pure: no Electron imports.
 */
import type { Locale } from '@shared/types';

const zh = {
  'tray.tooltip': 'Agent Office · {needs} 人等你{errors}{maybe} · {deliveries} 份交付',
  'tray.tooltipWorking': 'Agent Office · {needs} 人等你{errors}{maybe} · {deliveries} 份交付 · {working} 人工作中',
  'tray.header': '等你 {needs}{errors}{maybe} · 交付 {deliveries} · 工作中 {working}',
  'tray.errorTooltip': ' · {n} 人出错',
  'tray.errorTooltipOne': ' · {n} 人出错',
  'tray.errorHeader': ' · 出错 {n}',
  'tray.errorHeaderOne': ' · 出错 {n}',
  'tray.maybeTooltip': ' · {n} 人可能在等你',
  'tray.maybeHeader': ' · 可能在等 {n}',
  'tray.maybeDetail': '可能在等你',
  'tray.unconfirmed': '暂时无法确认',
  'tray.empty': '办公室里还没有人',
  'tray.delivered': '交付待看',
  'tray.deliveredTitle': '交付：{title}',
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
  'wmenu.agentDetail': '打开详情',
  'wmenu.agentAck': '标记已阅',
  'wmenu.agentCopyResume': '复制恢复命令',
  'wmenu.agentResume': '在终端继续',
  'wmenu.form': '形态',
  'wmenu.form.office': '迷你办公室',
  'wmenu.form.roster': '员工横排',
  'wmenu.form.pill': '极简状态条',
  'wmenu.ackAll': '全部已阅',
  'wmenu.openOffice': '打开办公室',
  'wmenu.focus': '专注',
  'wmenu.focusOn': '专注中',
  'wmenu.focusUntil': '专注到 {time}',
  'wmenu.focus30': '30 分钟',
  'wmenu.focus60': '1 小时',
  'wmenu.focusToday': '到今天结束',
  'wmenu.focusOff': '关闭',
  'wmenu.size': '大小',
  'wmenu.size.1': '小',
  'wmenu.size.2': '中',
  'wmenu.size.3': '大',
  'wmenu.alwaysOnTop': '置顶',
  'wmenu.clickThrough': '点击穿透',
  'wmenu.hide': '隐藏挂件',
  'wmenu.quit': '退出',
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
  'tray.tooltip': 'Agent Office · {needs} need you{errors}{maybe} · {deliveries} to review',
  'tray.tooltipWorking': 'Agent Office · {needs} need you{errors}{maybe} · {deliveries} to review · {working} working',
  'tray.header': '{needs} need you{errors}{maybe} · {deliveries} to review · {working} working',
  'tray.errorTooltip': ' · {n} errors',
  'tray.errorTooltipOne': ' · {n} error',
  'tray.errorHeader': ' · {n} errors',
  'tray.errorHeaderOne': ' · {n} error',
  'tray.maybeTooltip': ' · {n} may need you',
  'tray.maybeHeader': ' · {n} may need you',
  'tray.maybeDetail': 'May need you',
  'tray.unconfirmed': 'Unconfirmed',
  'tray.empty': 'Nobody is in the office yet',
  'tray.delivered': 'To review',
  'tray.deliveredTitle': 'Finished: {title}',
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
  'wmenu.agentDetail': 'Open Details',
  'wmenu.agentAck': 'Mark as Seen',
  'wmenu.agentCopyResume': 'Copy Resume Command',
  'wmenu.agentResume': 'Continue in Terminal',
  'wmenu.form': 'Form',
  'wmenu.form.office': 'Mini Office',
  'wmenu.form.roster': 'Team Row',
  'wmenu.form.pill': 'Status Pill',
  'wmenu.ackAll': 'Mark All as Seen',
  'wmenu.openOffice': 'Open Office',
  'wmenu.focus': 'Focus',
  'wmenu.focusOn': 'Focus (On)',
  'wmenu.focusUntil': 'Focus until {time}',
  'wmenu.focus30': '30 Minutes',
  'wmenu.focus60': '1 Hour',
  'wmenu.focusToday': 'Until End of Day',
  'wmenu.focusOff': 'Off',
  'wmenu.size': 'Size',
  'wmenu.size.1': 'Small',
  'wmenu.size.2': 'Medium',
  'wmenu.size.3': 'Large',
  'wmenu.alwaysOnTop': 'Always on Top',
  'wmenu.clickThrough': 'Click-Through',
  'wmenu.hide': 'Hide Widget',
  'wmenu.quit': 'Quit',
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
