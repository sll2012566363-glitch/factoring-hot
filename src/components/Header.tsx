'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import AccountMenu from '@/components/account/AccountMenu';

/** 主导航：区域观察位于主题追踪与行业日报之间，单行横向滚动。 */
const MAIN_NAV = [
  { href: '/', label: '编辑精选' },
  { href: '/all', label: '实时动态' },
  { href: '/topics', label: '主题追踪' },
  { href: '/regions', label: '区域观察' },
  { href: '/report', label: '行业日报' },
  { href: '/report/weekly', label: '周度复盘' },
  { href: '/report/monthly', label: '月度观察' },
  { href: '/about', label: '关于本站' },
];

/** 取最长前缀匹配，避免 /report 在 /report/weekly 下也被点亮。 */
function activeHref(pathname: string): string | null {
  const matched = MAIN_NAV
    .filter(({ href }) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return matched?.href ?? null;
}

export default function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const [keyword, setKeyword] = useState('');
  const current = activeHref(pathname);

  return (
    <header className="site-head">
      <div className="wrap">
        <div className="head-top">
          <Link href="/" className="brand">
            <span className="brand-logo">保</span>
            <div>
              <div className="brand-cn">保理与供应链金融资讯平台</div>
              <div className="brand-en">FACTORING &amp; SUPPLY CHAIN FINANCE INTELLIGENCE</div>
            </div>
          </Link>
          <div className="head-right">
            <form
              className="search"
              onSubmit={(event) => {
                event.preventDefault();
                // 关键词必须带过去：原来只 push('/all')，用户输了词却被丢掉，
                // 搜索框等于摆设。空词时仍进资料库，让人从全量开始挑。
                const trimmed = keyword.trim();
                router.push(trimmed ? `/all?q=${encodeURIComponent(trimmed)}` : '/all');
              }}
            >
              <input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索行业动态"
                aria-label="搜索行业动态"
              />
              <button type="submit" aria-label="搜索">
                <Search size={15} />
              </button>
            </form>
            <AccountMenu />
          </div>
        </div>
      </div>
      <nav className="mainnav">
        <div className="wrap">
          {MAIN_NAV.map(({ href, label }) => (
            <Link key={href} href={href} className={current === href ? 'active' : ''}>
              {label}
            </Link>
          ))}
        </div>
      </nav>
    </header>
  );
}
