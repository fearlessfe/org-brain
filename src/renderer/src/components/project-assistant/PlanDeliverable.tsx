import { Fragment } from 'react'
import { extractTerminalHttpLinks } from '../../../../shared/terminal/links/terminal-http-url-extraction'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'

export function DeliverableText({ text }: { text: string }) {
  const links = extractTerminalHttpLinks(text)
  let offset = 0
  return (
    <>
      {links.map(({ url, startIndex, endIndex }) => {
        const prefix = text.slice(offset, startIndex)
        offset = endIndex
        return (
          <Fragment key={startIndex}>
            {prefix}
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
      {text.slice(offset)}
    </>
  )
}
