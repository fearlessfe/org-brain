import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'

export function AssistantMarkdown({ text, growing = false }: { text: string; growing?: boolean }) {
  return (
    <CommentMarkdown
      content={text}
      variant="document"
      growing={growing}
      renderMermaid={false}
      allowFileUriLinks={false}
      expandImages={false}
      className="text-sm text-foreground"
      onLinkClick={(event, href) => {
        if (!href || !/^https?:\/\//i.test(href)) {
          event.preventDefault()
        }
      }}
    />
  )
}
