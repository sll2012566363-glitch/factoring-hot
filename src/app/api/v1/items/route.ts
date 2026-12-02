/**
 * GET /api/v1/items
 *
 * v1 与 /api/public/items 读同一份实现：字段、ETag、游标分页完全一致，
 * 只是 v1 额外接受 `limit`（等价 take）和 `window=24h|7d`（等价 since）。
 */
export { GET, OPTIONS } from '../../public/items/route';
