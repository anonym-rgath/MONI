import type { ButtonHTMLAttributes } from 'react'

const KINDS = {
  primary: 'min-h-11.5 rounded-lg bg-accent px-4 font-medium text-on-accent disabled:opacity-60',
  second: 'min-h-10 rounded-lg border border-control px-3 font-medium disabled:opacity-60',
  link: 'min-h-11 rounded-lg px-3 text-accent underline underline-offset-3',
} as const

export function Button({ kind = 'second', type = 'button', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof KINDS }) {
  return <button {...rest} type={type} className={`cursor-pointer disabled:cursor-not-allowed ${KINDS[kind]} ${className}`} />
}
