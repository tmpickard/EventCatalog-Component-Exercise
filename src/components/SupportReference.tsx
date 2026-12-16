import { useState } from 'react';

interface SupportReferenceProps {
  requestId?: string;
}

export default function SupportReference({ requestId }: SupportReferenceProps) {
  const [copyStatus, setCopyStatus] = useState('');
  if (requestId === undefined) return null;

  const copyReference = async () => {
    try {
      await navigator.clipboard.writeText(requestId);
      setCopyStatus('Copied.');
    } catch {
      setCopyStatus('Copy unavailable; select the reference to copy it.');
    }
  };

  return (
    <p>
      Support reference: <code>{requestId}</code>{' '}
      <button type="button" onClick={() => void copyReference()}>
        Copy reference
      </button>
      {copyStatus && <span role="status"> {copyStatus}</span>}
    </p>
  );
}
