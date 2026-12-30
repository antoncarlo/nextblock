'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useAccount, useChainId, useWaitForTransactionReceipt, useWriteContract } from 'wagmi';
import { VAULT_FACTORY_ABI } from '@/config/contracts';
import { useMarketRefreshOn } from '@/hooks/useMarketRefresh';
import { useAddresses } from '@/hooks/useAddresses';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { Intro } from '@/components/nb/Intro';
import { useSignIn } from '@/components/nb/SignIn';
import { TxSteps, type TxStep } from '@/components/nb/TxSteps';
import { BackLink, Empty } from '@/components/nb/ui';
import { explorerAddress, explorerTx, plainTxError } from '@/lib/nb/tx';

// Opening a vault is allowed on chain to a Syndicate only: the page shows the form to the
// wallets the chain would accept, and the chain refuses the others whatever the page shows.

/** Starting points for the two terms a vault fixes. They fill the fields and nothing else. */
const PRESETS = [
  { id: 'cautious', label: 'Cautious', bufferBps: 3000, feeBps: 50, description: '30% kept as free cash, 0.50% yearly fee.' },
  { id: 'balanced', label: 'Balanced', bufferBps: 2000, feeBps: 100, description: '20% kept as free cash, 1.00% yearly fee.' },
  { id: 'committed', label: 'Committed', bufferBps: 1000, feeBps: 150, description: '10% kept as free cash, 1.50% yearly fee.' },
] as const;

const BUFFER_MIN = 100;
const BUFFER_MAX = 5000;
const FEE_MAX = 500;

interface FormState {
  vaultName: string;
  tokenName: string;
  tokenSymbol: string;
  bufferBps: string;
  feeBps: string;
}

const INITIAL_FORM: FormState = { vaultName: '', tokenName: '', tokenSymbol: '', bufferBps: '2000', feeBps: '100' };

/** Basis points written as a percentage, and back. */
const asPercent = (bps: string) => (bps === '' ? '' : String(Number(bps) / 100));
const asBps = (percent: string) => (percent.trim() === '' || Number.isNaN(Number(percent)) ? '' : String(Math.round(Number(percent) * 100)));

function Header({ lead }: { lead: string }) {
  return (
    <Intro>
      <BackLink href="/app/syndicates/vaults">Back to Vaults</BackLink>
      <h1 className="nb-title">Open a vault</h1>
      <p className="nb-lead">{lead}</p>
    </Intro>
  );
}

export default function CreateVaultPage() {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const addresses = useAddresses();
  const { openSignIn } = useSignIn();
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [step, setStep] = useState<1 | 2>(1);

  const { writeContract, data: txHash, isPending, error: writeError, reset } = useWriteContract();
  const { isLoading: isConfirming, data: receipt } = useWaitForTransactionReceipt({ hash: txHash });
  useMarketRefreshOn(receipt);
  // Success is what the receipt's status says: a reverted transaction has a receipt too.
  const isConfirmed = receipt?.status === 'success';
  const isReverted = receipt?.status === 'reverted';

  const access = useProtocolAccess();
  const mayOpen = access.status === 'onchain' && (access.isCurator || access.isOwner);

  const update = useCallback((key: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleDeploy = useCallback(() => {
    if (!address || !addresses.vaultFactory) return;
    writeContract({
      address: addresses.vaultFactory,
      abi: VAULT_FACTORY_ABI,
      functionName: 'createVault',
      args: [form.tokenName, form.tokenSymbol, form.vaultName, address, BigInt(form.bufferBps), BigInt(form.feeBps)],
    });
  }, [address, addresses.vaultFactory, form, writeContract]);

  const buffer = Number(form.bufferBps);
  const fee = Number(form.feeBps);
  const bufferOk = form.bufferBps !== '' && buffer >= BUFFER_MIN && buffer <= BUFFER_MAX;
  const feeOk = form.feeBps !== '' && fee >= 0 && fee <= FEE_MAX;
  const namesOk = Boolean(form.vaultName.trim() && form.tokenName.trim() && form.tokenSymbol.trim());
  const valid = namesOk && bufferOk && feeOk;
  const preset = PRESETS.find((p) => String(p.bufferBps) === form.bufferBps && String(p.feeBps) === form.feeBps)?.id;

  if (!isConnected) {
    return (
      <>
        <Header lead="A vault takes deposits and puts them behind reinsurance portfolios. The wallet that opens it is its Syndicate." />
        <div className="nb-wrap nb-body nb-narrow">
          <Empty title="Sign in to open a vault">
            <button type="button" className="nb-btn nb-btn--primary" onClick={() => openSignIn()}>
              Sign in
            </button>
          </Empty>
        </div>
      </>
    );
  }

  if (!mayOpen) {
    return (
      <>
        <Header lead="A vault takes deposits and puts them behind reinsurance portfolios. The wallet that opens it is its Syndicate." />
        <div className="nb-wrap nb-body nb-narrow">
          <section className="nb-card">
            <div className="nb-card__head">
              <h2 className="nb-h2">This wallet cannot open a vault yet</h2>
            </div>
            <p className="nb-card__lead">
              Only a Syndicate opens a vault: a company that has applied, has been verified and has been approved by
              NextBlock.
            </p>
            <ol className="nb-numbered">
              <li>
                <strong>Apply as a Syndicate.</strong> Say who the company is and where it is licensed.
              </li>
              <li>
                <strong>Verify the company and its people.</strong> NextBlock reviews the licence and the documents.
              </li>
              <li>
                <strong>Get approved.</strong> From then on this wallet can open vaults here.
              </li>
            </ol>
            <div className="nb-actions nb-actions--flush">
              <Link href="/app/apply" className="nb-btn nb-btn--primary">
                Get access
              </Link>
            </div>
          </section>
        </div>
      </>
    );
  }

  if (isConfirmed && receipt) {
    const created = receipt.logs?.[0]?.address;
    return (
      <>
        <Header lead="The vault is open and recorded on chain." />
        <div className="nb-wrap nb-body nb-narrow">
          <section className="nb-card" role="status">
            <div className="nb-card__head">
              <h2 className="nb-h2">{form.vaultName} is open</h2>
            </div>
            <dl className="nb-rows">
              {created && (
                <div>
                  <dt>Address of the vault</dt>
                  <dd>
                    <a className="nb-link nb-break" href={explorerAddress(chainId, created) ?? undefined} target="_blank" rel="noreferrer">
                      {created}
                    </a>
                  </dd>
                </div>
              )}
              <div>
                <dt>Share</dt>
                <dd>
                  {form.tokenName}, {form.tokenSymbol}
                </dd>
              </div>
            </dl>
            <div className="nb-actions nb-actions--flush">
              <Link className="nb-btn nb-btn--primary" href="/app/syndicates/vaults">
                Go to my vaults
              </Link>
              <button
                type="button"
                className="nb-btn nb-btn--secondary"
                onClick={() => {
                  setForm(INITIAL_FORM);
                  setStep(1);
                  reset();
                }}
              >
                Open another
              </button>
            </div>
          </section>
        </div>
      </>
    );
  }

  const steps: TxStep[] = [
    {
      label: 'Open the vault',
      state: isReverted || writeError ? 'failed' : isPending || isConfirming ? 'active' : 'waiting',
      note: isPending ? 'Confirm in your wallet.' : isConfirming ? 'Waiting for confirmation.' : undefined,
      href: txHash ? explorerTx(chainId, txHash) ?? undefined : undefined,
    },
  ];
  const busy = isPending || isConfirming;

  return (
    <>
      <Header lead="A vault takes deposits and puts them behind reinsurance portfolios. You will be its Syndicate. Its name, its share and its two terms are fixed when it is opened." />
      <div className="nb-wrap nb-body nb-narrow nb-stack">
        <ol className="nb-chips nb-chips--flush nb-chips--list" aria-label="Steps">
          <li>
            <button type="button" className="nb-chip" aria-pressed={step === 1} onClick={() => setStep(1)}>
              1. Name and terms
            </button>
          </li>
          <li>
            <button type="button" className="nb-chip" aria-pressed={step === 2} disabled={!valid} onClick={() => setStep(2)}>
              2. Review and open
            </button>
          </li>
        </ol>

        {step === 1 && (
          <form
            className="nb-stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) setStep(2);
            }}
          >
            <section className="nb-card">
              <div className="nb-card__head">
                <h2 className="nb-h2">Name and share</h2>
              </div>
              <div className="nb-fields">
                <div className="nb-field nb-field--wide">
                  <label className="nb-label" htmlFor="cv-name">
                    Name of the vault
                  </label>
                  <input id="cv-name" className="nb-input" type="text" value={form.vaultName} onChange={(e) => update('vaultName', e.target.value)} placeholder="Balanced Core" aria-describedby="cv-name-hint" required />
                  <p id="cv-name-hint" className="nb-hint">
                    Shown on the Market and on the vault page.
                  </p>
                </div>
                <div className="nb-field">
                  <label className="nb-label" htmlFor="cv-token">
                    Name of the share
                  </label>
                  <input id="cv-token" className="nb-input" type="text" value={form.tokenName} onChange={(e) => update('tokenName', e.target.value)} placeholder="NextBlock Balanced Core" aria-describedby="cv-token-hint" required />
                  <p id="cv-token-hint" className="nb-hint">
                    What wallets show for the share investors receive.
                  </p>
                </div>
                <div className="nb-field">
                  <label className="nb-label" htmlFor="cv-symbol">
                    Symbol of the share
                  </label>
                  <input id="cv-symbol" className="nb-input" type="text" value={form.tokenSymbol} onChange={(e) => update('tokenSymbol', e.target.value.slice(0, 8))} placeholder="nbBAL" aria-describedby="cv-symbol-hint" required />
                  <p id="cv-symbol-hint" className="nb-hint">
                    At most 8 characters.
                  </p>
                </div>
              </div>
            </section>

            <section className="nb-card">
              <div className="nb-card__head">
                <h2 className="nb-h2">Terms</h2>
              </div>
              <p className="nb-card__lead">Start from one of these, or write your own figures below.</p>
              <div className="nb-choices" role="group" aria-label="Starting points">
                {PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="nb-choice"
                    aria-pressed={preset === p.id}
                    onClick={() => setForm((prev) => ({ ...prev, bufferBps: String(p.bufferBps), feeBps: String(p.feeBps) }))}
                  >
                    <strong>{p.label}</strong>
                    <span>{p.description}</span>
                  </button>
                ))}
              </div>
              <div className="nb-fields">
                <div className="nb-field">
                  <label className="nb-label" htmlFor="cv-buffer">
                    Free cash kept (%)
                  </label>
                  <input id="cv-buffer" className="nb-input" type="text" inputMode="decimal" value={asPercent(form.bufferBps)} onChange={(e) => update('bufferBps', asBps(e.target.value.replace(/[^0-9.]/g, '')))} aria-describedby="cv-buffer-hint" aria-invalid={!bufferOk} />
                  <p id="cv-buffer-hint" className={bufferOk ? 'nb-hint' : 'nb-error'}>
                    {bufferOk ? 'The part of the vault never put behind portfolios, so exits and claims can be paid.' : 'Enter a figure between 1 and 50.'}
                  </p>
                </div>
                <div className="nb-field">
                  <label className="nb-label" htmlFor="cv-fee">
                    Yearly fee (%)
                  </label>
                  <input id="cv-fee" className="nb-input" type="text" inputMode="decimal" value={asPercent(form.feeBps)} onChange={(e) => update('feeBps', asBps(e.target.value.replace(/[^0-9.]/g, '')))} aria-describedby="cv-fee-hint" aria-invalid={!feeOk} />
                  <p id="cv-fee-hint" className={feeOk ? 'nb-hint' : 'nb-error'}>
                    {feeOk ? 'Charged on what the vault holds. It goes to the protocol, not to the Syndicate.' : 'Enter a figure between 0 and 5.'}
                  </p>
                </div>
              </div>
            </section>

            <div className="nb-actions nb-actions--flush nb-actions--end">
              <button type="submit" className="nb-btn nb-btn--primary" disabled={!valid}>
                Review
              </button>
            </div>
          </form>
        )}

        {step === 2 && (
          <>
            <section className="nb-card">
              <div className="nb-card__head">
                <h2 className="nb-h2">{form.vaultName}</h2>
              </div>
              <dl className="nb-rows">
                <div>
                  <dt>Share</dt>
                  <dd>
                    {form.tokenName}, {form.tokenSymbol}
                  </dd>
                </div>
                <div>
                  <dt>Free cash kept</dt>
                  <dd>{asPercent(form.bufferBps)}%</dd>
                </div>
                <div>
                  <dt>Yearly fee</dt>
                  <dd>{asPercent(form.feeBps)}%</dd>
                </div>
                <div>
                  <dt>Syndicate</dt>
                  <dd className="nb-break">{address}</dd>
                </div>
                <div>
                  <dt>Network</dt>
                  <dd>Base Sepolia</dd>
                </div>
              </dl>
              <p className="nb-sheet__note">Opening the vault is one transaction from your wallet. It costs network gas and cannot be undone.</p>
              {(busy || isReverted || writeError) && <TxSteps steps={steps} />}
              {isReverted && (
                <p className="nb-notice nb-notice--danger" role="alert">
                  The transaction was refused on chain. No vault was opened.
                </p>
              )}
              {writeError && (
                <p className="nb-notice nb-notice--danger" role="alert">
                  {plainTxError(writeError.message, 'No vault was opened.')}
                </p>
              )}
              {!addresses.vaultFactory && <p className="nb-notice">Vaults cannot be opened on this network yet.</p>}
            </section>
            <div className="nb-actions nb-actions--flush nb-actions--between">
              <button type="button" className="nb-btn nb-btn--secondary" onClick={() => setStep(1)} disabled={busy}>
                Back
              </button>
              <button type="button" className="nb-btn nb-btn--primary" onClick={handleDeploy} disabled={busy || !addresses.vaultFactory} data-busy={busy || undefined}>
                {isPending ? 'Confirm in your wallet' : isConfirming ? 'Opening the vault' : 'Open the vault'}
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
