# Strategie dei syndicate (nbST) — contratti

Data: 2026-12-13. Schermate: I-2, S-1..S-6. Decisioni del titolare: tutto il disegno approvato; la pubblicazione aspetta Wavenure.

## Cosa esiste ora

`StrategyFactory` crea una strategia in Draft (ruolo UNDERWRITING_CURATOR_ROLE, il chiamante è il syndicate) con il mandato fissato alla creazione. La pubblicazione apre la raccolta solo se la simulazione è stata attestata on-chain da chi ha `SIMULATION_ATTESTER_ROLE`. Quel ruolo oggi non è dato a nessuno: è il punto in cui si collega Wavenure.

`StrategyVault` è un ERC-4626 su USDC che emette nbST e compra nbRV dei vault della VaultFactory. Stati: Draft, Funding, Live, Refunding.

## Passi di governance per ogni strategia

1. KYC operator: `setWhitelist(strategy, true)` e `setKycExpiry` (la strategia è un detentore verificato, non una venue: così il premio tardivo pagato sulle sue quote va a lei).
2. Owner tramite timelock: deploy di una `RedemptionQueue(roles, strategy, epoch)`, `setApprovedVenue(queue, true)`, `setExitQueue(strategy, queue)`.
3. Wavenure (o chi consegna la sua simulazione): `attestSimulation(strategy, reportHash)`.
4. Syndicate: `publish(strategy)`.

## Invarianti

| Invariante | Vale | Dove | Test |
|---|---|---|---|
| Un solo prezzo: nbRV valutati solo con convertToAssets del vault | sì | positionValue | test_reduce_throughVaultQueue_roundTrip |
| La cassa nel prezzo è il libro interno, mai balanceOf | sì | _idle, harvest | test_donation_doesNotMoveThePrice, mutazione verificata |
| Chi entra prima di un salto ed esce subito non guadagna | sì | lockedProfit, 7 giorni | test_attack_*, testFuzz_jump_* |
| Il libro cassa non supera i USDC reali | sì | _idleAccounted | invariant_cashBookBacked |
| Nessun valore dal nulla | sì | totalAssets | invariant_noValueFromNothing |
| Peso massimo per vault e buffer minimo | sì | allocate | testFuzz_allocate_respectsMandate |
| Vault in pausa o con sinistro aperto: niente entrate, uscite o acquisti | sì | exitsHeld | test_heldVaultPaused_* |
| Mandato immutabile | sì | nessun setter | test_mandate_invalid_reverts |
| Pubblicazione senza simulazione attestata | no, impossibile | StrategyFactory.publish | test_publish_withoutSimulation_reverts |
| Il controllo di compatibilità (PML, concentrazione per peril) è on-chain | no | off-chain, con motivazione registrata se forzato | test_allocate_overrideReason_isDisclosed |

## Lezione Hylo (11 dic 2026)

Hylo aveva due prezzi per lo stesso asset: un tasso salvato e aggiornato una volta per epoca, e quello reale. L'attaccante ha comprato e venduto sulla differenza dentro la stessa epoca. Qui ogni prezzo viene da una sola fonte. Il prestito con nbRV in garanzia (NavShareOracle) usa già il minore tra il valore attestato e quello reale.

## Da fare

Frontend I-2 e S-1..S-6, subgraph degli eventi strategia, script di deploy, collegamento Wavenure (S-5/S-6 e attestazione).
