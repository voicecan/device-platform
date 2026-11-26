import { OPEN_PLATFORM_PERMISSIONS, type OpenPlatformPermission } from '@voicecan/contracts';

type BrowserLocale = 'en' | 'zh-CN';

export function consentLocale(preference: string | undefined, acceptLanguage: string | undefined): BrowserLocale {
  if (preference === 'en' || preference === 'zh-CN') return preference;
  let locale: BrowserLocale = 'en';
  let priority = 0;
  for (const item of (acceptLanguage ?? '').split(',')) {
    const [tag = '', quality] = item.trim().split(';');
    const language = tag.trim().toLowerCase().split('-')[0];
    if (language !== 'en' && language !== 'zh') continue;
    const weight = quality === undefined ? 1 : Number(quality.trim().replace(/^q=/i, ''));
    if (!Number.isFinite(weight) || weight <= priority || weight > 1) continue;
    locale = language === 'zh' ? 'zh-CN' : 'en';
    priority = weight;
  }
  return locale;
}

const zhPermissions: Readonly<Record<OpenPlatformPermission, string>> = {
  'devices:read': '读取设备元数据。',
  'devices:sync': '请求服务器同步设备。',
  'commands:read': '读取命令执行状态。',
  'recordings:read': '读取录音元数据。',
  'recordings:download_link:create': '创建短期有效的录音外部下载链接。',
  'recordings:download_link:revoke': '撤销此应用创建的下载授权。',
  'events:read': '读取设备事件元数据。',
};

export function permissionCopy(locale: BrowserLocale, scope: string): string {
  const permission = OPEN_PLATFORM_PERMISSIONS.find((item) => item.code === scope);
  if (locale === 'zh-CN') return permission ? zhPermissions[permission.code] : '访问已授权的 Voicecan 资源。';
  return permission?.description ?? 'Access an authorized Voicecan resource.';
}

export const consentCopy = {
  en: {
    product: 'Device Platform', language: 'Language', remote: 'Remote MCP authorization',
    titlePrefix: 'Authorize ', headingPrefix: 'Allow ', headingSuffix: ' to connect?',
    lead: 'Review the application and permissions before continuing.',
    dynamic: 'Dynamically registered client',
    dynamicHint: 'Voicecan has not verified this client. Continue only if you started this connection.',
    application: 'Connect to application',
    applicationHint: 'The selected application controls which devices and data this client can access.',
    permissions: 'Requested permissions',
    redirect: 'After approval, you will return to',
    https: 'Secure HTTPS callback', local: 'Local callback on this device',
    cancel: 'Cancel', approve: 'Authorize connection',
    footer: 'This authorization uses PKCE and grants only the permissions shown above.',
    expired: 'Your session expired. Sign in and try again.',
    failed: 'Authorization could not be completed. Return to your client and try again.',
    scopeDenied: 'The selected application does not grant every requested permission.',
    partial: 'The client asked for more permissions than this application grants. Only the permissions above are approved.',
    invalidRedirect: 'The server did not return a valid callback address. Return to your client and try again.',
    noApplication: 'No application in your group grants these permissions to a remote MCP client yet. Create one in AI connections, then start the connection from your client again.',
    requestedPermissions: 'Requested permissions',
    createApplication: 'Create the connection in AI connections',
    back: 'Open Voicecan Admin',
  },
  'zh-CN': {
    product: '设备平台', language: '语言', remote: '远程 MCP 授权',
    titlePrefix: '授权 ', headingPrefix: '允许 ', headingSuffix: ' 连接吗？',
    lead: '请核对应用和所请求的权限，再继续授权。',
    dynamic: '动态注册的客户端',
    dynamicHint: 'Voicecan 尚未验证此客户端。请确认是你发起的连接，再继续。',
    application: '选择要连接的应用',
    applicationHint: '所选应用决定此客户端可访问哪些设备和数据。',
    permissions: '请求的权限',
    redirect: '批准后将返回',
    https: 'HTTPS 安全回调', local: '本机回调',
    cancel: '取消', approve: '授权连接',
    footer: '此流程使用 PKCE，仅授予上方列出的权限。',
    expired: '登录会话已过期，请重新登录后重试。',
    failed: '授权未能完成，请返回客户端重试。',
    scopeDenied: '所选应用未授予全部请求的权限。',
    partial: '客户端请求的权限多于该应用可授予的范围，仅批准上方列出的权限。',
    invalidRedirect: '服务器未返回有效的回调地址，请返回客户端重试。',
    noApplication: '你所在的组还没有允许远程 MCP 客户端使用这些权限的应用。请先在「AI 连接」中创建，再从客户端重新发起连接。',
    requestedPermissions: '请求的权限',
    createApplication: '在 AI 连接中创建该应用',
    back: '打开 Voicecan 管理端',
  },
} as const;
