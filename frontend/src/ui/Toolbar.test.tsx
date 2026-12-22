import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { Table } from './Table'
import { Count } from './Toolbar'

const table = (n: number | undefined) => <Table single left={<Count n={n} />} id="t-h" title="Users" header={['Name']}><tr><td>Ada</td></tr></Table>

test('the only table of a page shows the number of entries instead of its title, but keeps the name', () => {
  const { rerender } = render(table(1))
  expect(screen.getByText('1 entry')).toBeInTheDocument()
  expect(screen.queryByRole('heading')).toBeNull()
  expect(screen.getByRole('region', { name: 'Users' })).toBeInTheDocument()
  rerender(table(3))
  expect(screen.getByText('3 entries')).toBeInTheDocument()
  rerender(table(undefined)) // still loading: no number
  expect(screen.queryByText(/entr/)).toBeNull()
})
