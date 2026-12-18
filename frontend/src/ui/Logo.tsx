import { t } from '../strings/en'

// The word mark from public/moni.svg, inline so the owl and the i-dot take --brand and the letters the text colour of
// either theme (an <img> would keep the file's dark letters on a dark ground). Keep the paths in step with moni.svg.
export function Logo({ className = 'h-7' }: { className?: string }) {
  return (
    <svg role="img" aria-label={t('app.title')} viewBox="0 0 824 224" className={`w-auto ${className}`}>
      <g fill="var(--brand)">
        <path d="M0 72A72 72 0 0 1 124 22L151 48Q162 58 173 48L200 22A72 72 0 0 1 324 72V152A72 72 0 0 1 181 142C199 187 264 174 264 130V89C264 67 244 60 229 72L181 111Q162 127 143 111L95 72C80 60 60 67 60 89V130C60 174 125 187 143 142A72 72 0 0 1 0 152Z" />
        <circle cx="110" cy="128" r="15" />
        <circle cx="214" cy="128" r="15" />
        <circle cx="808" cy="53" r="16" />
      </g>
      <g fill="currentColor">
        <path d="M384 181V124C384 78 435 61 465 90C495 61 546 78 546 124V181H514V125C514 100 481 100 481 125V181H449V125C449 100 416 100 416 125V181Z" />
        <path fillRule="evenodd" d="M611 76a54 54 0 1 0 0 108a54 54 0 1 0 0-108M611 106a24 24 0 1 0 0 48a24 24 0 1 0 0-48" />
        <path d="M678 181V81H709V91C730 65 777 73 777 119V181H745V125C745 99 710 101 710 127V181ZM792 81H824V181H792Z" />
      </g>
    </svg>
  )
}
