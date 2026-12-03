/**
 * 后台操作的报错翻译。
 *
 * 数据库函数里 raise 的是英文短语（`cannot remove last admin`），
 * 直接抛到界面上管理员只会看到一串英文，还得猜自己哪一步做错了。
 * 这些短语同时也是**规则说明**——它们写的是「为什么不允许」，
 * 所以翻译要照着限制本身讲，而不是笼统说「操作失败」。
 */

/** 平台代理有时会给消息加 `DATABASE_P0001: ` 前缀，比对前先剥掉。 */
export function stripPlatformPrefix(raw: string): string {
  return raw.replace(/^DATABASE_[A-Z0-9]+:\s*/, '').trim();
}

const MESSAGES: Record<string, string> = {
  // 身份与权限
  forbidden: '当前账号没有管理员权限',
  'not authenticated': '登录状态已失效，请重新登录后再试',
  no_profile: '账号资料还没建好，刷新页面再试一次',

  // 管理员保护：这三条是防止把站点锁死的门禁，说清后果比说「不允许」有用
  'cannot demote yourself': '不能降级自己。要交出管理权限，请让另一位管理员来改你的角色。',
  'cannot remove last admin': '这是站点唯一的管理员，降级之后就没人能进后台了。先把另一个账号设为管理员。',
  'cannot disable yourself': '不能停用自己。停用会立刻把你踢出登录状态，而且没人能再改回来。',
  'cannot disable last admin': '这是站点唯一的管理员，停用之后就没人能进后台了。先把另一个账号设为管理员。',
  cannot_delete_last_admin: '当前账号是唯一管理员，不能注销。请先把管理权限交给其他人。',

  // 取值校验
  'invalid role': '角色值不合法，只支持普通用户与管理员',
  'invalid status': '状态值不合法，只支持正常与停用',
  bad_status: '反馈状态值不合法',

  // 自助恢复
  admin_exists: '站点还有在职管理员，不需要恢复。让他到「用户」页把你的角色改成管理员即可。',
  not_found: '这条记录已不存在，刷新一下看看',
};

/**
 * 把数据库/平台的原始报错翻成一句人话。
 * 认不出来的原样带上——宁可显示英文，也不能吞成「操作失败」让人无处查。
 */
export function describeAdminError(raw: string | null | undefined): string {
  if (!raw) return '操作失败，没有拿到具体原因';
  const key = stripPlatformPrefix(raw);
  return MESSAGES[key] || key;
}
