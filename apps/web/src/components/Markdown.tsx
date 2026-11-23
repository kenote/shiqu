import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useMemo } from 'react';

marked.setOptions({ gfm: true, breaks: false });

/**
 * Markdown 渲染。内容来自用户（或分享链接的访客），一律先 sanitize 再插入 DOM，
 * 否则一个 `<img onerror=...>` 就能在预览页里执行脚本。
 */
export default function Markdown({ text }: { text: string }) {
  const html = useMemo(() => {
    const raw = marked.parse(text, { async: false });
    return DOMPurify.sanitize(raw as string, {
      USE_PROFILES: { html: true },
      // 表单控件一律禁掉；input 只留 GFM 任务列表的 checkbox（下面靠 CSS 收口）
      FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option'],
      FORBID_ATTR: ['style'],
    });
  }, [text]);

  return <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
