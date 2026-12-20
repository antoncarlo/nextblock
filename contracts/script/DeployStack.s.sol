// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {ProtocolRoles, ProtocolRoleConstants} from "../src/ProtocolRoles.sol";
import {ShareTimeLedger} from "../src/ShareTimeLedger.sol";
import {PastPremiumPool} from "../src/PastPremiumPool.sol";
import {ComplianceRegistry} from "../src/ComplianceRegistry.sol";
import {PortfolioRegistry} from "../src/PortfolioRegistry.sol";
import {ClaimReceipt} from "../src/ClaimReceipt.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {InsuranceVault} from "../src/InsuranceVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {VaultDeployer} from "../src/VaultDeployer.sol";
import {PremiumDistributor} from "../src/PremiumDistributor.sol";
import {NavOracle} from "../src/NavOracle.sol";
import {VaultAllocator} from "../src/VaultAllocator.sol";
import {AIAssessor} from "../src/AIAssessor.sol";
import {ClaimManager} from "../src/ClaimManager.sol";
import {BordereauOracle} from "../src/BordereauOracle.sol";
import {UmaBordereauOracle} from "../src/UmaBordereauOracle.sol";
import {AdapterRegistry} from "../src/AdapterRegistry.sol";
import {NextBlockLens} from "../src/NextBlockLens.sol";

/// @title DeployStack
/// @author Anton Carlo Santoro
/// @notice Phase 11: full institutional stack deployment for **Base Sepolia
///         staging and local Anvil only**. Hard chain guard: any other chain
///         (including any mainnet) reverts.
///
///         NOT idempotent by design: every run deploys a FRESH stack and
///         overwrites `deployments/<chainId>-staging.json`. Reuse an existing
///         deployment by NOT re-running this script.
///
///         Order of operations (documented; tested in DeployStack.t.sol):
///           1. Settlement asset (MockUSDC staging faucet, or USDC_ADDRESS reuse)
///           2. ProtocolRoles (deployer = initial OWNER)
///           3. Registries + receipt + compliance registry
///           4. Oracle/AI layer (NavOracle, AIAssessor)
///           5. Economic modules (PremiumDistributor, VaultAllocator, ClaimManager)
///           6. Attestation + adapter layer (bordereau oracle, AdapterRegistry). On Base
///              Sepolia with a real settlement asset the bordereau oracle is the UMA-backed
///              one, bonded in that asset; the bond-less stand-in is deployed only on local
///              chains and for the throwaway mock-asset deployment.
///           7. VaultFactory + staging vault
///           8. Wiring: vault claimManager/vaultAllocator binding (Phase 9.5 sole
///              paths), ClaimManager as the only receipt minter
///           9. Canonical role grants (ordered; deployer keeps OWNER for staging)
///          10. NextBlockLens with the full module address book
///          11. On-chain verification: code.length, roles, lens availability
///          12. deployments JSON output
///
///         SECURITY: no real keys, no production addresses, no real funds.
///         PRIVATE_KEY in .env is a TESTNET placeholder. For production a
///         multisig/timelock handover (OWNER_ROLE) is mandatory — out of scope.
contract DeployStack is Script, ProtocolRoleConstants {
    // --- Chain guard ---
    uint256 public constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint256 public constant ANVIL_CHAIN_ID = 31337;

    /// @notice UMA's Optimistic Oracle V3 on Base Sepolia.
    address public constant UMA_OOV3_BASE_SEPOLIA = 0x0F7fC5E6482f096380db6158f978167b57388deE;
    /// @notice The bond a bordereau assertion posts unless BORDEREAU_BOND says otherwise: 10 USDC.
    uint256 public constant DEFAULT_BORDEREAU_BOND = 10e6;

    /// @notice Yearly management fee of a vault whose creator names none (business plan: 1% on TVL).
    uint256 public constant DEFAULT_MANAGEMENT_FEE_BPS = 100;
    /// @notice Performance fee of every vault (business plan: 15% of the yield above the hurdle).
    uint256 public constant DEFAULT_PERFORMANCE_FEE_BPS = 1_500;
    /// @notice Yearly hurdle of the performance fee (business plan: 6%).
    uint256 public constant DEFAULT_HURDLE_BPS = 600;

    /// @notice Fee the cedant pays on a claim paid (business plan: 0.3% of claims settled).
    uint256 public constant DEFAULT_CLAIMS_FEE_BPS = 30;

    /// @notice The fees the factory is given at deployment: the defaults above.
    uint256 public managementFeeBps = DEFAULT_MANAGEMENT_FEE_BPS;
    /// @notice See managementFeeBps.
    uint256 public performanceFeeBps = DEFAULT_PERFORMANCE_FEE_BPS;
    /// @notice See managementFeeBps.
    uint256 public hurdleBps = DEFAULT_HURDLE_BPS;
    /// @notice The claims fee the ClaimManager is given at deployment.
    uint256 public claimsFeeBps = DEFAULT_CLAIMS_FEE_BPS;

    /// @notice Makes the stack about to be deployed one whose vaults charge no fee.
    /// @dev For tests whose figures are about something else (a queue, a premium, a loan)
    ///      and are checked to the unit. No deployment calls it: DeployStack.t.sol checks
    ///      that a stack deployed as it is charges the defaults.
    function withoutFees() external {
        managementFeeBps = 0;
        performanceFeeBps = 0;
        hurdleBps = 0;
        claimsFeeBps = 0;
    }

    error DeployStack__UnexpectedChain(uint256 chainId);
    error DeployStack__VerificationFailed(string check);
    /// @notice An operational role resolved to the deployer on a shared chain.
    /// @param name The environment variable that was left unset or set to the deployer.
    error DeployStack__RoleNotSeparated(string name);
    /// @notice An asset address was configured but nothing is deployed there.
    /// @param asset The configured settlement asset.
    error DeployStack__AssetNotDeployed(address asset);
    /// @notice No real settlement asset was configured on a shared chain.
    error DeployStack__MockAssetOnSharedChain();
    /// @notice The configured UMA oracle has no code on this chain.
    /// @param oracle The address that was expected to be UMA's Optimistic Oracle V3.
    error DeployStack__UmaNotDeployed(address oracle);

    /// @notice The operator addresses a deployment hands roles to.
    /// @dev Passed as a value so tests and tooling can deploy a separated-roles
    ///      world without touching process-global env (vm.setEnv races across
    ///      parallel suites).
    struct RoleConfig {
        address owner;
        address curator;
        address sentinel;
        address committee;
        address allocatorBot;
        address oracleNode;
        address cedant;
        address kycOperator;
    }

    // --- Deployed stack (storage keeps the script stack-shallow) ---
    MockUSDC public usdc;
    ProtocolRoles public protocolRoles;
    ClaimReceipt public claimReceipt;
    ComplianceRegistry public compliance;
    PortfolioRegistry public portfolioRegistry;
    NavOracle public navOracle;
    AIAssessor public assessor;
    PremiumDistributor public distributor;
    VaultAllocator public allocator;
    ClaimManager public claimManager;
    /// @dev The bond-less stand-in. Zero when the UMA-backed oracle is deployed.
    BordereauOracle public bordereau;
    /// @dev The UMA-backed oracle. Zero when the stand-in is deployed.
    UmaBordereauOracle public umaBordereau;
    /// @dev Whichever of the two backs the Lens, the keeper and the app.
    address public bordereauModule;
    AdapterRegistry public adapterRegistry;
    VaultFactory public factory;
    VaultDeployer public vaultDeployer;
    ShareTimeLedger public shareLedger;
    PastPremiumPool public pastPremiumPool;
    InsuranceVault public vault;
    NextBlockLens public lens;

    // --- Role configuration (env-driven; defaults to deployer for staging) ---
    address public deployer;
    address public ownerAddr;

    /// @dev When set, the stack is broadcast as this address with no key in the
    ///      script: the operator signs with a Foundry keystore (--account). Zero
    ///      keeps the key-based path every test and the staging CLI use.
    address internal senderOverride;

    /// @dev Name of the deployment record: deployments/<chainId>-<tag>.json. A
    ///      second generation on the same chain gets its own record and never
    ///      overwrites the one the app reads.
    string internal deploymentTag = "staging";
    address public curatorAddr;
    address public sentinelAddr;
    address public committeeAddr;
    address public allocatorBotAddr;
    address public oracleNodeAddr;
    address public cedantAddr;
    address public kycOperatorAddr;
    /// @dev Optional settlement-asset override (set by runWithConfig; the CLI
    ///      path feeds it from USDC_ADDRESS).
    address internal usdcOverrideAddr;
    /// @dev Set by runWithUma so tests need no process-global env.
    bool internal umaOverridden;
    address internal umaOracleOverride;
    uint256 internal bordereauBondOverride;

    /// @dev CLI entrypoint: reads configuration from env, then delegates.
    function run() external {
        runWithConfig(
            vm.envUint("PRIVATE_KEY"), // testnet placeholder key only
            vm.envOr("WRITE_DEPLOYMENT_JSON", true),
            usdcFromEnv()
        );
    }

    /// @notice Reads the settlement asset from USDC_ADDRESS.
    /// @dev On Base Sepolia the vault must settle in a real USDC: an unset variable
    ///      would otherwise fall through to the staging MockUSDC, which is a token
    ///      anyone can mint. ALLOW_MOCK_USDC=true is the explicit opt-out for a
    ///      throwaway deployment. Local chains keep the mock as the default.
    function usdcFromEnv() public view returns (address asset) {
        asset = vm.envOr("USDC_ADDRESS", address(0));
        if (asset == address(0) && block.chainid == BASE_SEPOLIA_CHAIN_ID && !vm.envOr("ALLOW_MOCK_USDC", false)) {
            revert DeployStack__MockAssetOnSharedChain();
        }
    }

    /// @dev Parameterized entrypoint: tests call this directly so no test ever
    ///      touches process-global env (vm.setEnv races across parallel suites
    ///      — a foreign USDC_ADDRESS made lens verification fail flakily).
    function runWithConfig(uint256 pk, bool writeJson, address usdcOverride) public {
        runWithRoles(pk, writeJson, usdcOverride, rolesFromEnv(vm.addr(pk)));
    }

    /// @dev Like runWithRoles, with the bordereau backend chosen by argument: `umaOracle_` zero
    ///      deploys the stand-in, anything else deploys the UMA-backed oracle against it.
    function runWithUma(
        uint256 pk,
        bool writeJson,
        address usdcOverride,
        RoleConfig memory roles,
        address umaOracle_,
        uint256 bond
    ) public {
        umaOverridden = true;
        umaOracleOverride = umaOracle_;
        bordereauBondOverride = bond;
        runWithRoles(pk, writeJson, usdcOverride, roles);
    }

    /// @dev Fully parameterized entrypoint: roles are an argument, not env.
    /// @notice Deploys the stack broadcast as `sender`, who signs with a keystore,
    ///         and writes the record under `tag`.
    /// @param sender The address the operator signs with (--account/--sender)
    /// @param writeJson Whether to write the deployment record
    /// @param usdcOverride Settlement asset, or zero to deploy the MockUSDC
    /// @param roles The role holders
    /// @param tag Record name: deployments/<chainId>-<tag>.json
    function runAsSender(
        address sender,
        bool writeJson,
        address usdcOverride,
        RoleConfig memory roles,
        string memory tag
    ) public {
        senderOverride = sender;
        deploymentTag = tag;
        runWithRoles(0, writeJson, usdcOverride, roles);
    }

    function runWithRoles(uint256 pk, bool writeJson, address usdcOverride, RoleConfig memory roles) public {
        _guardChain();

        deployer = senderOverride != address(0) ? senderOverride : vm.addr(pk);
        usdcOverrideAddr = usdcOverride;
        _applyRoles(roles);

        if (senderOverride != address(0)) vm.startBroadcast(senderOverride);
        else vm.startBroadcast(pk);
        _deployCore();
        _deployModules();
        _deployVault();
        _wireAndGrant();
        _deployLens();
        vm.stopBroadcast();

        _verifyDeployment();

        if (writeJson) {
            _writeAddresses();
        }
        _logSummary();
    }

    // --- Steps ---

    function _guardChain() internal view {
        if (block.chainid != BASE_SEPOLIA_CHAIN_ID && block.chainid != ANVIL_CHAIN_ID) {
            revert DeployStack__UnexpectedChain(block.chainid);
        }
    }

    /// @notice Reads the eight role addresses from env, each defaulting to
    ///         `fallbackHolder`. Defaulting every role to one key is the
    ///         staging convenience; it deploys a world with no separation of
    ///         duties in it, so on a shared chain set all eight.
    function rolesFromEnv(address fallbackHolder) public view returns (RoleConfig memory roles) {
        roles.owner = vm.envOr("OWNER_ADDRESS", fallbackHolder);
        roles.curator = vm.envOr("CURATOR_ADDRESS", fallbackHolder);
        roles.sentinel = vm.envOr("SENTINEL_ADDRESS", fallbackHolder);
        roles.committee = vm.envOr("COMMITTEE_ADDRESS", fallbackHolder);
        roles.allocatorBot = vm.envOr("ALLOCATOR_ADDRESS", fallbackHolder);
        roles.oracleNode = vm.envOr("ORACLE_ADDRESS", fallbackHolder);
        roles.cedant = vm.envOr("CEDANT_ADDRESS", fallbackHolder);
        roles.kycOperator = vm.envOr("KYC_OPERATOR_ADDRESS", fallbackHolder);

        // On the shared testnet an unset variable must not quietly become "this
        // role belongs to the deployer". That deployment passes every
        // separation-of-duty check while proving nothing, because it has no
        // separation left to violate. ALLOW_SINGLE_KEY=true is the explicit
        // opt-out for the person who really means it.
        if (block.chainid == BASE_SEPOLIA_CHAIN_ID && !vm.envOr("ALLOW_SINGLE_KEY", false)) {
            _requireSeparated(roles, fallbackHolder);
        }
    }

    /// @dev OWNER_ADDRESS is exempt: the deployer keeps OWNER_ROLE through the
    ///      staging deploy by design and hands it to the timelock afterwards.
    function _requireSeparated(RoleConfig memory roles, address deployer_) internal pure {
        if (roles.curator == deployer_) revert DeployStack__RoleNotSeparated("CURATOR_ADDRESS");
        if (roles.allocatorBot == deployer_) revert DeployStack__RoleNotSeparated("ALLOCATOR_ADDRESS");
        if (roles.sentinel == deployer_) revert DeployStack__RoleNotSeparated("SENTINEL_ADDRESS");
        if (roles.committee == deployer_) revert DeployStack__RoleNotSeparated("COMMITTEE_ADDRESS");
        if (roles.kycOperator == deployer_) revert DeployStack__RoleNotSeparated("KYC_OPERATOR_ADDRESS");
        if (roles.oracleNode == deployer_) revert DeployStack__RoleNotSeparated("ORACLE_ADDRESS");
        if (roles.cedant == deployer_) revert DeployStack__RoleNotSeparated("CEDANT_ADDRESS");
    }

    function _applyRoles(RoleConfig memory roles) internal {
        ownerAddr = roles.owner;
        curatorAddr = roles.curator;
        sentinelAddr = roles.sentinel;
        committeeAddr = roles.committee;
        allocatorBotAddr = roles.allocatorBot;
        oracleNodeAddr = roles.oracleNode;
        cedantAddr = roles.cedant;
        kycOperatorAddr = roles.kycOperator;
    }

    function _deployCore() internal {
        // Settlement asset: reuse the configured USDC if it is deployed,
        // otherwise deploy the staging MockUSDC faucet.
        address usdcEnv = usdcOverrideAddr;
        if (usdcEnv != address(0)) {
            // A configured asset that is not there is a mistake (wrong chain, a typo),
            // not a request for a mock: say so instead of deploying one in silence.
            if (usdcEnv.code.length == 0) revert DeployStack__AssetNotDeployed(usdcEnv);
            usdc = MockUSDC(usdcEnv);
        } else {
            usdc = new MockUSDC();
        }

        protocolRoles = new ProtocolRoles(deployer);
        claimReceipt = new ClaimReceipt(address(protocolRoles));
        compliance = new ComplianceRegistry(address(protocolRoles));
        portfolioRegistry = new PortfolioRegistry(address(protocolRoles));
    }

    function _deployModules() internal {
        navOracle = new NavOracle(address(protocolRoles), address(portfolioRegistry));
        assessor = new AIAssessor(address(protocolRoles));
        distributor = new PremiumDistributor(address(usdc), address(protocolRoles), address(portfolioRegistry));
        allocator = new VaultAllocator(address(protocolRoles), address(portfolioRegistry), address(navOracle));
        claimManager = new ClaimManager(
            address(protocolRoles), address(portfolioRegistry), address(assessor), address(claimReceipt)
        );
        _deployBordereau();
        adapterRegistry = new AdapterRegistry(address(protocolRoles));
    }

    /// @notice The UMA oracle the bordereau oracle is built on for this deployment, or zero for
    ///         the stand-in. Base Sepolia with a real settlement asset uses UMA's deployment.
    ///         The throwaway mock-asset deployment keeps the stand-in, because a token anyone
    ///         can mint is not on UMA's bond whitelist. Local chains keep the stand-in unless
    ///         UMA_OOV3_ADDRESS names an oracle (a fork of Base Sepolia, for rehearsal).
    function umaOracle() public view returns (address) {
        if (umaOverridden) return umaOracleOverride;
        if (block.chainid == BASE_SEPOLIA_CHAIN_ID) {
            return usdcOverrideAddr == address(0) ? address(0) : UMA_OOV3_BASE_SEPOLIA;
        }
        return vm.envOr("UMA_OOV3_ADDRESS", address(0));
    }

    function _deployBordereau() internal {
        address uma = umaOracle();
        if (uma == address(0)) {
            bordereau = new BordereauOracle(address(protocolRoles), address(portfolioRegistry));
            bordereauModule = address(bordereau);
            return;
        }
        // A wrong address would otherwise surface as an opaque revert in the constructor.
        if (uma.code.length == 0) revert DeployStack__UmaNotDeployed(uma);
        uint256 bond = umaOverridden ? bordereauBondOverride : vm.envOr("BORDEREAU_BOND", DEFAULT_BORDEREAU_BOND);
        // The constructor asks UMA to accept the settlement asset as the bond currency and
        // reverts at deployment if it does not.
        umaBordereau =
            new UmaBordereauOracle(address(protocolRoles), address(portfolioRegistry), uma, address(usdc), bond);
        bordereauModule = address(umaBordereau);
    }

    function _deployVault() internal {
        vaultDeployer = new VaultDeployer();
        // The ledger of who held the shares, and for how long. Every vault the
        // factory creates reports to it from its first share.
        shareLedger = new ShareTimeLedger();
        factory = new VaultFactory(
            address(usdc),
            address(protocolRoles),
            address(compliance),
            address(portfolioRegistry),
            address(vaultDeployer),
            address(claimManager),
            address(shareLedger)
        );
        // Bind-once: only this factory can deploy vaults through the deployer.
        vaultDeployer.bindFactory(address(factory));
        // The fees of the business plan, on every vault from the first: 1% a year of
        // management where the creator names none, 15% of the gain above a 6% yearly
        // hurdle. Set before any vault exists: a vault's fees are fixed when it is created.
        factory.setFeeDefaults(managementFeeBps, performanceFeeBps, hurdleBps);
        // The distributor sends premium only to a vault this factory created.
        distributor.setVaultFactory(address(factory));
        // The premium of days already covered is set aside here and paid to who
        // held the shares then. Without it a late premium would be refused.
        pastPremiumPool = new PastPremiumPool(address(usdc), address(shareLedger), address(distributor));
        distributor.setPastPremiumPool(address(pastPremiumPool));
        // A cedant that still owes premium is paid its claims less what it owes:
        // the two contracts name each other, and neither acts for anyone else.
        distributor.setClaimManager(address(claimManager));
        claimManager.setPremiumDistributor(address(distributor));
        // The claims fee of the business plan: 0.3% of every claim paid, out of what the
        // cedant receives.
        claimManager.setClaimsFee(claimsFeeBps);
        // The factory binds the claim manager into every vault it creates. This grant
        // must land BEFORE the first createVault, not in the later wiring phase,
        // or the vault is born with no claim path — exactly the state this
        // ordering exists to prevent.
        protocolRoles.grantRole(VAULT_FACTORY_ROLE, address(factory));

        // createVault requires curator role on caller AND manager.
        protocolRoles.grantRole(UNDERWRITING_CURATOR_ROLE, deployer);
        if (curatorAddr != deployer) {
            protocolRoles.grantRole(UNDERWRITING_CURATOR_ROLE, curatorAddr);
        }
        vault = InsuranceVault(
            // Share symbol intentionally avoids a "USDC"/stable connotation: the
            // share is a NAV-bearing reinsurance vault token, not a 1:1 stablecoin.
            factory.createVault(
                "NextBlock Reinsurance Vault - Balanced", "nbUSDC-BAL", "Balanced Core", curatorAddr, 2000, 0
            )
        );
        // The deployer held the curator role only to create the vault above.
        // When a distinct curator was configured, hand the role back: otherwise
        // the deployer stays an underwriting curator for good and the deployment
        // is not the separated one the configuration describes.
        if (curatorAddr != deployer) {
            protocolRoles.revokeRole(UNDERWRITING_CURATOR_ROLE, deployer);
        }
    }

    function _wireAndGrant() internal {
        // Phase 9.5 binding: the vault trusts exactly these two contracts.
        vault.setClaimManager(address(claimManager));
        vault.setVaultAllocator(address(allocator));
        claimReceipt.setAuthorizedMinter(address(claimManager), true);

        // Ordered canonical grants (contracts first, then operators).
        protocolRoles.grantRole(ALLOCATOR_ROLE, address(allocator));
        protocolRoles.grantRole(PREMIUM_DEPOSITOR_ROLE, address(distributor));
        protocolRoles.grantRole(VAULT_FACTORY_ROLE, address(factory));

        protocolRoles.grantRole(ALLOCATOR_ROLE, allocatorBotAddr);
        protocolRoles.grantRole(SENTINEL_ROLE, sentinelAddr);
        protocolRoles.grantRole(CLAIMS_COMMITTEE_ROLE, committeeAddr);
        protocolRoles.grantRole(ORACLE_ROLE, oracleNodeAddr);
        protocolRoles.grantRole(AUTHORIZED_CEDANT_ROLE, cedantAddr);
        protocolRoles.grantRole(KYC_OPERATOR_ROLE, kycOperatorAddr);
        // Fees leave for the treasury as they arise. Until the governance Safe is
        // known (the governance migration names it) the treasury is the owner
        // this deployment was configured with.
        protocolRoles.setTreasury(ownerAddr);
        if (ownerAddr != deployer) {
            // Staging handover: grant OWNER to the configured owner. The
            // deployer keeps OWNER for staging operability; production
            // requires a multisig/timelock handover + deployer revocation.
            protocolRoles.grantRole(OWNER_ROLE, ownerAddr);
        }
    }

    function _deployLens() internal {
        lens = new NextBlockLens(
            address(protocolRoles),
            NextBlockLens.ModuleAddresses({
                portfolioRegistry: address(portfolioRegistry),
                complianceRegistry: address(compliance),
                vaultFactory: address(factory),
                premiumDistributor: address(distributor),
                navOracle: address(navOracle),
                vaultAllocator: address(allocator),
                claimManager: address(claimManager),
                aiAssessor: address(assessor),
                bordereauOracle: bordereauModule,
                adapterRegistry: address(adapterRegistry)
            })
        );
    }

    // --- Post-deploy verification (reverts the script on any failure) ---

    function _verifyDeployment() internal view {
        // 1. Address book validated: every module must have code.
        _requireCode(address(usdc), "usdc");
        _requireCode(address(protocolRoles), "protocolRoles");
        _requireCode(address(claimReceipt), "claimReceipt");
        _requireCode(address(compliance), "compliance");
        _requireCode(address(portfolioRegistry), "portfolioRegistry");
        _requireCode(address(navOracle), "navOracle");
        _requireCode(address(assessor), "assessor");
        _requireCode(address(distributor), "distributor");
        _requireCode(address(allocator), "allocator");
        _requireCode(address(claimManager), "claimManager");
        _requireCode(bordereauModule, "bordereau");
        if (address(umaBordereau) != address(0)) _verifyUmaBordereau();
        _requireCode(address(adapterRegistry), "adapterRegistry");
        _requireCode(address(factory), "factory");
        _requireCode(address(vaultDeployer), "vaultDeployer");
        _requireCode(address(vault), "vault");
        _requireCode(address(lens), "lens");

        // 2. Roles verified post-deploy.
        _requireRole(OWNER_ROLE, ownerAddr, "owner");
        _requireRole(UNDERWRITING_CURATOR_ROLE, curatorAddr, "curator");
        _requireRole(SENTINEL_ROLE, sentinelAddr, "sentinel");
        _requireRole(CLAIMS_COMMITTEE_ROLE, committeeAddr, "committee");
        _requireRole(ALLOCATOR_ROLE, allocatorBotAddr, "allocatorBot");
        _requireRole(ALLOCATOR_ROLE, address(allocator), "allocatorContract");
        _requireRole(ORACLE_ROLE, oracleNodeAddr, "oracleNode");
        _requireRole(AUTHORIZED_CEDANT_ROLE, cedantAddr, "cedant");
        _requireRole(KYC_OPERATOR_ROLE, kycOperatorAddr, "kycOperator");
        _requireRole(PREMIUM_DEPOSITOR_ROLE, address(distributor), "distributor");

        // 3. Phase 9.5 binding: sole claim/allocation paths.
        if (vault.claimManager() != address(claimManager)) {
            revert DeployStack__VerificationFailed("vault.claimManager binding");
        }
        if (vault.vaultAllocator() != address(allocator)) {
            revert DeployStack__VerificationFailed("vault.vaultAllocator binding");
        }
        // The premium route knows which addresses are vaults: without the factory
        // the distributor binds nothing, and no premium could reach the vault.
        if (address(distributor.vaultFactory()) != address(factory)) {
            revert DeployStack__VerificationFailed("distributor.vaultFactory binding");
        }
        // The seed vault is a shared one, and answers the question at all: a
        // vault of an earlier generation would not.
        if (vault.dedicatedCedant() != address(0)) {
            revert DeployStack__VerificationFailed("seed vault is not shared");
        }
        // Every vault reports its share movements to the one ledger, and the
        // seed vault's first movement will be recorded there.
        if (factory.shareLedger() != address(shareLedger) || address(vault.shareLedger()) != address(shareLedger)) {
            revert DeployStack__VerificationFailed("shareLedger binding");
        }
        // A premium for days already covered has somewhere to go, and what is
        // set aside there is paid by the same ledger the vaults report to.
        if (
            address(distributor.pastPremiumPool()) != address(pastPremiumPool)
                || pastPremiumPool.distributor() != address(distributor)
                || address(pastPremiumPool.ledger()) != address(shareLedger)
        ) {
            revert DeployStack__VerificationFailed("pastPremiumPool binding");
        }
        if (
            distributor.claimManager() != address(claimManager)
                || address(claimManager.premiumDistributor()) != address(distributor)
        ) {
            revert DeployStack__VerificationFailed("claim offset binding");
        }
        // A deployment with no treasury would keep every fee inside the contracts.
        if (protocolRoles.treasury() != ownerAddr) {
            revert DeployStack__VerificationFailed("protocolRoles.treasury");
        }

        // 4. Lens configured and readable immediately after deploy.
        NextBlockLens.ProtocolStatusView memory ps = lens.getProtocolStatus();
        if (ps.modules.claimManager != address(claimManager)) {
            revert DeployStack__VerificationFailed("lens module book");
        }
        if (ps.vaultCount != 1) revert DeployStack__VerificationFailed("lens vaultCount");
        NextBlockLens.VaultDashboardView memory vd = lens.getVaultDashboard(address(vault));
        if (vd.status != NextBlockLens.DataStatus.AVAILABLE) {
            revert DeployStack__VerificationFailed("lens vault dashboard");
        }

        // 5. Settlement asset shape.
        if (usdc.decimals() != 6) revert DeployStack__VerificationFailed("usdc decimals");
    }

    /// @dev The UMA-backed oracle is wired to the oracle and the asset the deployment named.
    function _verifyUmaBordereau() internal view {
        if (address(umaBordereau.oracle()) != umaOracle()) {
            revert DeployStack__VerificationFailed("bordereau oracle address");
        }
        if (address(umaBordereau.bondCurrency()) != address(usdc)) {
            revert DeployStack__VerificationFailed("bordereau bond currency");
        }
        if (address(umaBordereau.protocolRoles()) != address(protocolRoles)) {
            revert DeployStack__VerificationFailed("bordereau roles");
        }
        // Readable end to end: asks UMA for its minimum bond on the currency.
        if (umaBordereau.effectiveBond() > umaBordereau.maxBond()) {
            revert DeployStack__VerificationFailed("bordereau bond above ceiling");
        }
    }

    function _requireCode(address target, string memory tag) internal view {
        if (target.code.length == 0) revert DeployStack__VerificationFailed(string.concat("no code: ", tag));
    }

    function _requireRole(bytes32 role, address holder, string memory tag) internal view {
        if (!protocolRoles.hasRole(role, holder)) {
            revert DeployStack__VerificationFailed(string.concat("missing role: ", tag));
        }
    }

    // --- Deterministic deployments JSON ---

    function _writeAddresses() internal {
        string memory obj = "deployment";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeUint(obj, "timestamp", block.timestamp);
        vm.serializeUint(obj, "lensVersion", lens.LENS_VERSION());
        vm.serializeUint(obj, "schemaVersion", lens.SCHEMA_VERSION());
        vm.serializeAddress(obj, "deployer", deployer);
        vm.serializeAddress(obj, "usdc", address(usdc));
        vm.serializeAddress(obj, "protocolRoles", address(protocolRoles));
        vm.serializeAddress(obj, "claimReceipt", address(claimReceipt));
        vm.serializeAddress(obj, "complianceRegistry", address(compliance));
        vm.serializeAddress(obj, "portfolioRegistry", address(portfolioRegistry));
        vm.serializeAddress(obj, "navOracle", address(navOracle));
        vm.serializeAddress(obj, "aiAssessor", address(assessor));
        vm.serializeAddress(obj, "premiumDistributor", address(distributor));
        vm.serializeAddress(obj, "vaultAllocator", address(allocator));
        vm.serializeAddress(obj, "claimManager", address(claimManager));
        vm.serializeAddress(obj, "bordereauOracle", bordereauModule);
        vm.serializeString(obj, "bordereauBackend", address(umaBordereau) == address(0) ? "standin" : "uma");
        vm.serializeAddress(
            obj,
            "umaOptimisticOracleV3",
            address(umaBordereau) == address(0) ? address(0) : address(umaBordereau.oracle())
        );
        vm.serializeAddress(obj, "adapterRegistry", address(adapterRegistry));
        vm.serializeAddress(obj, "vaultFactory", address(factory));
        vm.serializeAddress(obj, "vaultDeployer", address(vaultDeployer));
        vm.serializeAddress(obj, "shareTimeLedger", address(shareLedger));
        vm.serializeAddress(obj, "pastPremiumPool", address(pastPremiumPool));
        vm.serializeAddress(obj, "vault", address(vault));
        vm.serializeAddress(obj, "owner", ownerAddr);
        vm.serializeAddress(obj, "curator", curatorAddr);
        vm.serializeAddress(obj, "sentinel", sentinelAddr);
        vm.serializeAddress(obj, "committee", committeeAddr);
        vm.serializeAddress(obj, "allocatorBot", allocatorBotAddr);
        vm.serializeAddress(obj, "oracleNode", oracleNodeAddr);
        vm.serializeAddress(obj, "cedant", cedantAddr);
        vm.serializeAddress(obj, "kycOperator", kycOperatorAddr);
        string memory json = vm.serializeAddress(obj, "lens", address(lens));

        string memory path = string.concat("deployments/", vm.toString(block.chainid), "-", deploymentTag, ".json");
        vm.writeJson(json, path);
        console2.log("deployments JSON written:", path);
    }

    function _logSummary() internal view {
        console2.log("=== NextBlock staging stack deployed ===");
        console2.log("chainId:        ", block.chainid);
        console2.log("protocolRoles:  ", address(protocolRoles));
        console2.log("lens:           ", address(lens));
        console2.log("vault:          ", address(vault));
        console2.log("usdc:           ", address(usdc));
        console2.log("bordereau:      ", bordereauModule);
        console2.log(address(umaBordereau) == address(0) ? "bordereau backend: stand-in" : "bordereau backend: UMA");
        console2.log("NOT idempotent: each run deploys a fresh stack.");
    }
}
