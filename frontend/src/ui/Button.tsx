import type { ButtonHTMLAttributes } from 'react'

const KINDS = {
  primary: 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 font-medium text-on-primary hover:opacity-90 disabled:opacity-50 aria-disabled:opacity-50 md:min-h-10',
  second: 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-control bg-surface px-4 font-medium hover:bg-track disabled:opacity-50 aria-disabled:opacity-50 md:min-h-10',
  link: 'min-h-11 rounded-xl px-3 text-accent underline underline-offset-3',
} as const

export function Button({ kind = 'second', type = 'button', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof KINDS }) {
  return <button {...rest} type={type} className={`feedback cursor-pointer disabled:cursor-not-allowed aria-disabled:cursor-not-allowed ${KINDS[kind]} ${className}`} />
}
