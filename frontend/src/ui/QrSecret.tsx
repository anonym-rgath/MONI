import { toDataURL } from 'qrcode'
import { useEffect, useState } from 'react'
import { t } from '../strings/en'
import { Notice } from './Notice'

// QR code (only as a data: image in memory) and secret for typing in; shared by the initial setup and the change in the account.
export function QrSecret({ secret, uri }: { secret: string; uri: string }) {
  const [image, setImage] = useState('')
  const [qrError, setQrError] = useState(false)
  useEffect(() => {
    let current = true
    toDataURL(uri, { margin: 2, width: 192 }).then((u) => current && setImage(u), () => current && setQrError(true))
    return () => { current = false }
  }, [uri])
  return (
    <>
      {image && <img src={image} alt={t('twoFactor.qrAlt')} width={192} height={192} className="self-center rounded-lg" />}
      {qrError && <Notice kind="error">{t('twoFactor.qrError')}</Notice>}
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">{t('twoFactor.secret')}</span>
        <code className="num rounded-lg bg-bg p-3 break-all">{secret}</code>
      </div>
    </>
  )
}
