/**
 * 邀请码 / 恢复码相关的错误文案。
 *
 * 单独抽一个文件，是因为数据库函数抛出来的都是 `invalid_code`、`code_used`
 * 这样的裸标识符，直接显示给用户等于没说。这里做一次「标识符 → 人话」的映射。
 * 不引入任何依赖，方便单测直接跑。
 *
 * 顺序有意义：先用更具体的匹配，最后才落到泛化的 forbidden / not authenticated。
 */
const INVITE_ERRORS: Array<[RegExp, string]> = [
  [/invalid_recovery_code/, '恢复码不正确'],
  [/recovery_code_unset/, '站点尚未设置恢复码，无法自助认领；请让部署方在数据库侧处理'],
  [/code_too_short/, '恢复码至少 8 位'],
  [/code_used/, '这个邀请码已经用过了'],
  [/code_expired/, '这个邀请码已过期，请向管理员要一个新的'],
  [/code_revoked/, '这个邀请码已被撤销'],
  [/already_used/, '已经用过的邀请码不能撤销'],
  [/invite_not_found/, '找不到这条邀请，可能已被删除'],
  [/invalid_code/, '邀请码不存在，请核对后重试'],
  [/no_profile/, '账号档案还没建立，刷新页面后重试'],
  [/admin_exists/, '当前已有在职管理员，不能认领'],
  [/not authenticated/, '还没有登录'],
  [/forbidden/, '当前账号没有这个权限'],
];

/** 把库函数抛出的错误标识翻成人话；认不出来的原样返回，免得把真错误藏掉。 */
export function describeInviteError(message: string): string {
  const raw = message || '';
  for (const [pattern, text] of INVITE_ERRORS) {
    if (pattern.test(raw)) return text;
  }
  return raw;
}
