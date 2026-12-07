import { useLocation } from 'react-router'

import { ActionLink } from '../components/ActionLink.tsx'
import { Page } from '../components/Page.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { Statement } from '../components/Statement.tsx'

export function NotFoundPage() {
  const { pathname } = useLocation()

  return (
    <Page width="phone">
      <PageHeader title="No such page" facts={[pathname]} />

      <Statement size="instruction">Nothing lives here</Statement>

      <div>
        <ActionLink to="/">Go to the run</ActionLink>
      </div>
    </Page>
  )
}
