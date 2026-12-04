'use client';

import { useState } from 'react';
import { cloud, type FeedbackInsert } from '@/lib/cloud';
import { FEEDBACK_REASONS } from '@/lib/feedback-reasons';

interface FeedbackFormProps {
  /** 从文章页「本文有误」带过来的默认分类 */
  defaultReason?: string;
  /** 被反馈的文章标题，用于在表单顶部说明「你在反馈哪一篇」 */
  contextTitle?: string;
  /** 被反馈的页面地址；缺省时取当前地址 */
  contextUrl?: string;
}

/**
 * 站内纠错表单——数据落到云服务数据库 feedback 表。
 * 表策略为 insert-only：匿名可提交，任何人都不能在浏览器里读取别人的反馈。
 */
export default function FeedbackForm({ defaultReason, contextTitle, contextUrl }: FeedbackFormProps = {}) {
  const [category, setCategory] = useState<string>(
    defaultReason && FEEDBACK_REASONS.some((r) => r === defaultReason)
      ? defaultReason
      : FEEDBACK_REASONS[0]
  );
  const [content, setContent] = useState('');
  const [contact, setContact] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = content.trim();
    if (text.length < 5) {
      setStatus('error');
      setMessage('请至少写 5 个字，方便我们定位问题。');
      return;
    }
    setStatus('sending');
    setMessage('');

    try {
      // 可选字段留空时整个省略，避免显式 null 绕过默认值语义
      const row: FeedbackInsert = {
        category,
        content: text,
        page_url: contextUrl || (typeof window === 'undefined' ? '' : window.location.href),
      };
      if (contact.trim()) row.contact = contact.trim().slice(0, 120);

      // 不接 .select()：feedback 是 only-insert 表，没有任何 SELECT 策略，
      // INSERT ... RETURNING 会因读取权限被 RLS 拒绝（报的正是 "new row violates ..."）
      const { error } = await cloud.database.from('feedback').insert(row);
      if (error) {
        if (error.code === '42501' || /row-level security|42501/i.test(error.message || '')) {
          setMessage('提交被权限策略拒绝，请稍后重试。');
        } else if (`${error.message || ''}`.includes('401')) {
          setMessage('云服务连接失败，请稍后重试。');
        } else {
          setMessage(error.message || '提交失败，请稍后重试。');
        }
        setStatus('error');
        return;
      }
      setContent('');
      setContact('');
      setStatus('done');
      setMessage('已收到，感谢你帮我们把情报做准。');
    } catch {
      setStatus('error');
      setMessage('网络异常，反馈没有提交成功，请重试。');
    }
  }

  return (
    <section className="surface p-5 mt-4">
      <div className="rpt-h">
        <span className="rpt-h-bar" />
        <div>
          <p className="rpt-h-eyebrow">IN-APP FEEDBACK</p>
          <h3 className="section-title mt-1">直接在这里反馈</h3>
        </div>
      </div>
      <p className="text-sm text-[var(--muted)] mt-2">
        提交后会存入云端反馈表，不必先开 GitHub 账号；想公开讨论也可以用页面下方的 Issue 入口。
      </p>

      {contextTitle && (
        <p className="fb-context">
          正在反馈：<strong>{contextTitle}</strong>
          {contextUrl && (
            <>
              {' · '}
              <a href={contextUrl} rel="noopener noreferrer">回到该页</a>
            </>
          )}
        </p>
      )}

      <form onSubmit={submit} className="fb-form">
        <label className="fb-field">
          <span>反馈类型</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {FEEDBACK_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
          </select>
        </label>
        <label className="fb-field">
          <span>具体情况 <em>*</em></span>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={5}
            maxLength={2000}
            placeholder="哪篇文章、哪个字段不对？若涉及链接请一并贴出，方便定位。"
          />
        </label>
        <label className="fb-field">
          <span>联系方式（选填）</span>
          <input
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            maxLength={120}
            placeholder="邮箱或其他便于回复的方式"
          />
        </label>

        <div className="fb-actions">
          <button type="submit" className="primary-button" disabled={status === 'sending'}>
            {status === 'sending' ? '提交中…' : '提交反馈'}
          </button>
          {status === 'done' && <span className="fb-ok">{message}</span>}
          {status === 'error' && <span className="fb-err" role="alert">{message}</span>}
        </div>
      </form>
    </section>
  );
}
