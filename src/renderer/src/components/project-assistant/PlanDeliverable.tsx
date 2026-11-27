import { Fragment } from 'react'
import { extractTerminalHttpLinks } from '../../../../shared/terminal/links/terminal-http-url-extraction'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'

export function DeliverableText({ text }: { text: string }) {
  const links = extractTerminalHttpLinks(text)
  return (
    <>
      {links.map(({ url, startIndex, endIndex }, index) => {
        const previousEnd = index === 0 ? 0 : links[index - 1].endIndex
        return (
          <Fragment key={startIndex}>
            {text.slice(previousEnd, startIndex)}
            <a
              className="break-all underline underline-offset-2"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={openAppHttpLinkFromAnchor}
            >
              {text.slice(startIndex, endIndex)}
            </a>
          </Fragment>
        )
      })}
      {text.slice(links.at(-1)?.endIndex ?? 0)}
    </>
  )
}
