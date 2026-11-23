-- 0004_markdown_mime.sql —— 把已有的 Markdown 节点从 text/plain 纠正为 text/markdown
update nodes
   set mime = 'text/markdown; charset=utf-8'
 where not is_dir
   and mime = 'text/plain; charset=utf-8'
   and name ~* '\.(md|markdown|mdown|mkd|mdx)$';
