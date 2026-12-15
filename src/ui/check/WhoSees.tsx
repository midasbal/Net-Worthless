// Who sees what (SPEC 4.8), one tile for each party the app's requests reach.
import { CHECK_TEXT } from '@core/copy/check';

import { Icon } from '../landing/Icon';

export function WhoSees() {
  const { who } = CHECK_TEXT;
  return (
    <section className="ck-who" aria-labelledby="ck-who-h">
      <h2 id="ck-who-h">{who.title}</h2>
      <ul>
        {who.parties.map((party) => (
          <li key={party.id}>
            <div className="ck-who-top">
              <Icon name={party.icon} />
              <span className="ck-who-route" data-direct={party.direct ? '' : undefined}>
                {party.direct ? who.direct : who.relayed}
              </span>
            </div>
            <h3>{party.name}</h3>
            {party.host !== null && <p className="ck-who-host">{party.host}</p>}
            <dl>
              <dt>{who.sees}</dt>
              <dd>{party.sees}</dd>
              <dt className="ck-who-never">{who.never}</dt>
              <dd className="ck-who-never">{party.never}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}
