// A docs page's blocks, drawn: plain HTML and the one icon set, flat, with jade, amber and red in their own meanings. A figure
// is a <figure> with its caption, and reads in order without its boxes.
import { CHECK_TEXT } from '@core/copy/check';
import { DOCS_TEXT } from '@core/copy/docs';
import type { Block } from '@core/copy/docs/types';

import { Icon } from '../landing/Icon';

import { Copy } from './Copy';
import { Inline } from './Inline';

function Figure({ kind, caption, children }: { readonly kind: string; readonly caption: string; readonly children: React.ReactNode }) {
  return (
    <figure className={`dc-fig dc-${kind}`}>
      {children}
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

function One({ block }: { readonly block: Block }) {
  switch (block.kind) {
    case 'h':
      return (
        <h2 id={block.id} tabIndex={-1}>
          {block.text}
        </h2>
      );
    case 'p':
      return (
        <p className="dc-p">
          <Inline text={block.text} />
        </p>
      );
    case 'list':
      return (
        <ul className="dc-list">
          {block.items.map((item) => (
            <li key={item}>
              <Inline text={item} />
            </li>
          ))}
        </ul>
      );
    case 'steps':
      return (
        <ol className="dc-steps">
          {block.items.map((item, i) => (
            <li key={item.title}>
              <span className="dc-n" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </li>
          ))}
        </ol>
      );
    case 'note':
      return (
        <aside className="dc-note" data-tone={block.tone}>
          <Icon name={block.tone === 'warning' || block.tone === 'refused' ? 'alert' : 'eye'} />
          <div>
            <p className="dc-note-h">{block.title}</p>
            <p>
              <Inline text={block.text} />
            </p>
          </div>
        </aside>
      );
    case 'table':
      return (
        <div className="dc-table">
          <table>
            <caption>{block.caption}</caption>
            <thead>
              <tr>
                {block.head.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row) => (
                <tr key={row.join('|')}>
                  {row.map((text, i) => (
                    <td key={i} data-label={block.head[i]}>
                      <Inline text={text} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'code':
      return (
        <div className="dc-code">
          <div className="dc-code-top">
            <p>{block.label}</p>
            <Copy text={block.lines.join('\n')} label={DOCS_TEXT.copyShort} small />
          </div>
          <pre tabIndex={0}>
            <code>{block.lines.join('\n')}</code>
          </pre>
        </div>
      );
    case 'stats':
      return (
        <ul className="dc-stats" data-count={block.items.length}>
          {block.items.map((item) => (
            <li key={item.label} data-tone={item.tone ?? 'plain'}>
              <b>{item.value}</b>
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      );
    case 'tiles':
      return (
        <ul className="dc-tiles" data-count={block.items.length}>
          {block.items.map((item) => (
            <li key={item.title} data-tone={item.tone ?? 'plain'}>
              <div className="dc-tile-top">
                <Icon name={item.icon!} />
                {item.tag !== undefined && <span className="dc-tag">{item.tag}</span>}
              </div>
              <h3>{item.title}</h3>
              <p>
                <Inline text={item.text ?? ''} />
              </p>
            </li>
          ))}
        </ul>
      );
    case 'flow':
      return (
        <Figure kind="flow" caption={block.caption}>
          <ol data-count={block.nodes.length}>
            {block.nodes.map((node) => (
              <li key={node.title} data-tone={node.tone ?? 'plain'}>
                <Icon name={node.icon!} />
                <b>{node.title}</b>
                <span>{node.text}</span>
              </li>
            ))}
          </ol>
        </Figure>
      );
    case 'gate':
      return (
        <Figure kind="gate" caption={block.caption}>
          <ol>
            {block.steps.map((step, i) => (
              <li key={step.ask}>
                <div className="dc-ask">
                  <span className="dc-n">{String(i + 1).padStart(2, '0')}</span>
                  <b>{step.ask}</b>
                  <span className="dc-by">{step.by}</span>
                </div>
                <div className="dc-stop">
                  <b>{block.stops}</b>
                  <span>{step.stop}</span>
                </div>
                <p className="dc-pass">{block.pass}</p>
              </li>
            ))}
          </ol>
          <div className="dc-end" data-tone={block.end.tone ?? 'plain'}>
            <Icon name={block.end.icon!} />
            <b>{block.end.title}</b>
            <span>{block.end.text}</span>
          </div>
        </Figure>
      );
    case 'pipeline':
      return (
        <Figure kind="pipeline" caption={block.caption}>
          <ol>
            {block.stages.map((stage, i) => (
              <li key={stage.title} data-tone={stage.tone ?? 'plain'}>
                <span className="dc-n" aria-hidden="true">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <div>
                  <p className="dc-stage">
                    <b>{stage.title}</b>
                    <span className="dc-by">{stage.where}</span>
                  </p>
                  <p>{stage.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </Figure>
      );
    case 'lineage':
      return (
        <Figure kind="lineage" caption={block.caption}>
          <ul>
            {block.items.map((item) => (
              <li key={item.figure} data-tone={item.tone ?? 'plain'}>
                <ul className="dc-from">
                  {item.from.map((source) => (
                    <li key={source}>{source}</li>
                  ))}
                </ul>
                <span className="dc-arrow" aria-hidden="true" />
                <div>
                  <b>{item.figure}</b>
                  <p>{item.how}</p>
                </div>
              </li>
            ))}
          </ul>
        </Figure>
      );
    case 'scale':
      return (
        <Figure kind="scale" caption={block.caption}>
          <ol>
            <li data-tone="good">
              <b>{DOCS_TEXT.lastTrade}</b>
              <span>{DOCS_TEXT.current}</span>
            </li>
            {block.marks.map((mark) => (
              <li key={mark.at} data-tone={mark.tone}>
                <b>{mark.at}</b>
                <span>{mark.label}</span>
              </li>
            ))}
          </ol>
        </Figure>
      );
    case 'wires':
      return (
        <Figure kind="wires" caption={block.caption}>
          <ul>
            {block.lanes.map((lane) => (
              <li key={lane.what}>
                <ol>
                  {lane.path.map((stop, i) => (
                    <li key={stop} data-end={i === lane.path.length - 1 ? '' : undefined} data-ours={stop === DOCS_TEXT.ourServer ? '' : undefined}>
                      {stop}
                    </li>
                  ))}
                </ol>
                <p>{lane.what}</p>
              </li>
            ))}
          </ul>
        </Figure>
      );
    case 'layers':
      return (
        <Figure kind="layers" caption={block.caption}>
          <ol>
            {block.items.map((layer) => (
              <li key={layer.name}>
                <div className="dc-layer-top">
                  <b>{layer.name}</b>
                  <code>{layer.path}</code>
                  <span className="dc-tag">{layer.rule}</span>
                </div>
                <p>{layer.text}</p>
              </li>
            ))}
          </ol>
        </Figure>
      );
    case 'story':
      return (
        <Figure kind="story" caption={block.caption}>
          <p className="dc-story-name">{block.name}</p>
          <div>
            <p>
              <span>{block.listedLabel}</span>
              <s>{block.listed}</s>
            </p>
            <p data-real="">
              <span>{block.realLabel}</span>
              <b>{block.real}</b>
            </p>
          </div>
        </Figure>
      );
    case 'address':
      return (
        <div className="dc-address">
          <p className="dc-address-label">{block.label}</p>
          <p className="dc-address-value">{block.address}</p>
          <p>{block.text}</p>
        </div>
      );
    case 'who':
      return (
        <ul className="dc-tiles" data-count={CHECK_TEXT.who.parties.length}>
          {CHECK_TEXT.who.parties.map((party) => (
            <li key={party.id}>
              <div className="dc-tile-top">
                <Icon name={party.icon} />
                <span className="dc-tag">{party.direct ? CHECK_TEXT.who.direct : CHECK_TEXT.who.relayed}</span>
              </div>
              <h3>{party.name}</h3>
              <dl>
                <dt>{CHECK_TEXT.who.sees}</dt>
                <dd>{party.sees}</dd>
                <dt>{CHECK_TEXT.who.never}</dt>
                <dd>{party.never}</dd>
              </dl>
            </li>
          ))}
        </ul>
      );
  }
}

export function Blocks({ blocks }: { readonly blocks: readonly Block[] }) {
  return (
    <>
      {blocks.map((block, i) => (
        <One key={i} block={block} />
      ))}
    </>
  );
}
