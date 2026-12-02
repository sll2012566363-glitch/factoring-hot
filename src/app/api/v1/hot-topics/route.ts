/**
 * GET /api/v1/hot-topics
 *
 * 与 /api/public/hot-topics 同一实现，v1 额外接受 `limit`（等价 take）。
 */
export { GET, OPTIONS } from '../../public/hot-topics/route';
