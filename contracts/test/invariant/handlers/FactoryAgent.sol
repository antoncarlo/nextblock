// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseAgent} from "./BaseAgent.sol";
import {VaultFactory} from "../../../src/VaultFactory.sol";
import {VaultAllocator} from "../../../src/VaultAllocator.sol";
import {InsuranceVault} from "../../../src/InsuranceVault.sol";
import {PortfolioRegistry} from "../../../src/PortfolioRegistry.sol";
import {MockUSDC} from "../../../src/MockUSDC.sol";

/// @title FactoryAgent — A10
/// @author Anton Carlo Santoro
/// @notice Stands up new vaults, so the protocol is exercised as more than one
///         book at a time.
///
/// @dev Everything else in this suite runs against a single vault, which quietly
///      assumes away the question that matters most once a factory exists: does
///      a limit written for one vault still mean anything when there are five?
///
///      For percentage limits it does, and the arithmetic says so — if every
///      vault satisfies e_i <= L * b_i then sum(e_i) <= L * sum(b_i), so the
///      aggregate ratio cannot exceed L however many vaults are added. For
///      absolute ceilings it does not: N vaults each at the ceiling carry N
///      times it, which is why the allocator aggregates across the factory's
///      registry before checking one. This agent is what puts that under load
///      rather than under a fixed-number test.
///
///      Vaults are created sparingly. A run that spends its budget deploying
///      never gets far enough into any single book to find anything, and the
///      interesting states here are the ones that need capital, allocation and
///      claims to have accumulated first.
///
///      A registered vault that holds no line carries no exposure, and a ceiling
///      summed over vaults that carry none is a sum of zeros. So this agent also
///      writes lines on the registered vaults, through the allocator and with
///      the allocator's key, and aims one unit past the protocol-wide ceiling to
///      prove the refusal comes from the ceiling and from nothing else.
contract FactoryAgent is BaseAgent {
    VaultFactory internal immutable factory;
    VaultAllocator internal immutable allocator;
    PortfolioRegistry internal immutable portfolios;
    MockUSDC internal immutable usdc;

    address internal immutable curatorKey;
    address internal immutable stranger;
    /// @dev Holds ALLOCATOR_ROLE: proposes and executes the lines.
    address internal immutable allocatorKey;
    /// @dev Holds OWNER_ROLE: binds the allocator into a vault the factory has
    ///      just created, as the deployment does for the first vault.
    address internal immutable ownerKey;

    /// @notice The most vaults the registry may hold in a run, seeded ones included.
    /// @dev Three is already past the point where an aggregation bug shows, since
    ///      a sum over two vaults is where one would first appear. More costs
    ///      time on every call, because the ceiling is measured over the whole
    ///      registry after each one.
    uint256 public constant MAX_REGISTERED_VAULTS = 4;
    /// @dev How many portfolios an action walks, from the seeded one, looking for
    ///      one with room. Bounds the cost of a call late in a run, when cedants
    ///      have submitted many books that take no line yet.
    uint256 internal constant MAX_PORTFOLIOS_WALKED = 12;

    /// @notice Ghost: vaults this agent successfully created.
    uint256 public ghostVaultsCreated;
    /// @notice True if an address without the curator role created a vault.
    bool public strangerCreatedVault;
    /// @notice True if a vault the factory never made was accepted for allocation.
    bool public unregisteredVaultAllocated;
    /// @notice Ghost: lines this agent wrote on registered vaults.
    uint256 public ghostRegisteredAllocations;
    /// @notice Ghost: USDC those lines committed.
    uint256 public ghostRegisteredAllocated;
    /// @notice Ghost: lines refused because the cedant was at the protocol ceiling.
    uint256 public ghostProtocolCeilingRefusals;
    /// @notice True if a line that crossed the protocol-wide cedant ceiling went through.
    bool public protocolCeilingBreached;

    /// @notice A vault deployed outside the factory, kept to be refused.
    InsuranceVault public rogueVault;

    /// @notice Eligible investors, distinct from the actor list.
    address[] internal depositors;

    uint256 private salt = 1;

    constructor(
        VaultFactory factory_,
        VaultAllocator allocator_,
        PortfolioRegistry portfolios_,
        MockUSDC usdc_,
        address curatorKey_,
        address stranger_,
        InsuranceVault rogueVault_,
        address[] memory lps_,
        address allocatorKey_,
        address ownerKey_
    ) {
        factory = factory_;
        allocator = allocator_;
        portfolios = portfolios_;
        usdc = usdc_;
        curatorKey = curatorKey_;
        stranger = stranger_;
        allocatorKey = allocatorKey_;
        ownerKey = ownerKey_;
        rogueVault = rogueVault_;
        actors.push(curatorKey_);
        // Deposits must come from an eligible investor. The curator holds risk
        // authority, not a whitelist entry, so funding through it would fail on
        // every call and the new vaults would sit at a zero investable base —
        // where every concentration check passes trivially.
        for (uint256 i; i < lps_.length; ++i) {
            depositors.push(lps_[i]);
        }
        _track(this.createVault.selector);
        _track(this.createVaultAsStranger.selector);
        _track(this.fundNewestVault.selector);
        _track(this.allocateFromUnregisteredVault.selector);
        _track(this.allocateOnRegisteredVault.selector);
        _track(this.allocatePastTheProtocolCeiling.selector);
    }

    /// @notice Stand up a vault with sampled parameters.
    /// @dev Buffer and fee are drawn across the ranges the factory accepts, so
    ///      the multi-vault state is not four copies of one configuration.
    function createVault(uint256 bufferSeed, uint256 feeSeed) external {
        // Roughly one call in twelve. The rest of the budget belongs to the
        // agents that put capital and risk through the vaults that exist.
        if (!_chance(bufferSeed, 800)) return;
        if (factory.getVaults().length >= MAX_REGISTERED_VAULTS) return;

        uint256 n = salt++;
        uint256 buffer = _bounded(bufferSeed, 1_000, 5_000);
        uint256 fee = _bounded(feeSeed, 0, 200);

        vm.prank(curatorKey);
        try factory.createVault(
            string(abi.encodePacked("Sim Vault ", vm.toString(n))),
            string(abi.encodePacked("nbSIM", vm.toString(n))),
            string(abi.encodePacked("Sim Vault ", vm.toString(n))),
            curatorKey,
            buffer,
            fee
        ) returns (
            address created
        ) {
            // The factory binds the claim manager, not the allocator: without
            // this the new vault could take capital and never a line.
            vm.prank(ownerKey);
            InsuranceVault(created).setVaultAllocator(address(allocator));
            ghostVaultsCreated += 1;
            _record(this.createVault.selector, true);
        } catch {
            _record(this.createVault.selector, false);
        }
    }

    /// @notice Negative perimeter: a stranger tries to mint protocol capacity.
    /// @dev A vault the protocol recognises is a claim on the protocol's name.
    ///      If any address can create one, the registry the allocator trusts is
    ///      writable by anybody.
    function createVaultAsStranger(uint256 seed) external {
        uint256 n = salt++;

        vm.prank(stranger);
        try factory.createVault(
            string(abi.encodePacked("Rogue ", vm.toString(n))),
            string(abi.encodePacked("nbROG", vm.toString(n))),
            string(abi.encodePacked("Rogue ", vm.toString(n))),
            stranger,
            _bounded(seed, 1_000, 5_000),
            0
        ) {
            strangerCreatedVault = true;
            _record(this.createVaultAsStranger.selector, true);
        } catch {
            _record(this.createVaultAsStranger.selector, false);
        }
    }

    /// @notice Put capital into the most recently created vault.
    /// @dev A vault with no capital has an investable base of zero, so every
    ///      concentration check against it passes trivially and the multi-vault
    ///      question is never actually asked.
    function fundNewestVault(uint256 amountSeed, uint256 lpSeed) external {
        address[] memory vaults = factory.getVaults();
        if (vaults.length == 0) return;

        InsuranceVault v = InsuranceVault(vaults[vaults.length - 1]);
        if (depositors.length == 0) return;
        address lp = depositors[lpSeed % depositors.length];
        uint256 amount = _bounded(amountSeed, 10_000e6, 500_000e6);

        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(v), amount);
        try v.deposit(amount, lp) {
            _record(this.fundNewestVault.selector, true);
        } catch {
            _record(this.fundNewestVault.selector, false);
        }
        vm.stopPrank();
    }

    /// @notice Negative perimeter: allocate through a vault the factory never made.
    /// @dev The rogue vault is a real InsuranceVault with the same wiring,
    ///      deployed directly. It is the honest version of this attack: not a
    ///      malformed address that would revert on any call, but a working
    ///      contract that simply is not in the registry. If the allocator will
    ///      work with it, the registry is decoration.
    function allocateFromUnregisteredVault(uint256 pidSeed, uint256 amountSeed) external {
        if (address(rogueVault) == address(0)) return;
        uint256 total = portfolios.nextPortfolioId();
        if (total == 0) return;

        uint256 pid = pidSeed % total;
        uint256 amount = _bounded(amountSeed, 1e6, 100_000e6);

        vm.prank(curatorKey);
        try allocator.proposeAllocation(address(rogueVault), pid, amount) {
            unregisteredVaultAllocated = true;
            _record(this.allocateFromUnregisteredVault.selector, true);
        } catch {
            _record(this.allocateFromUnregisteredVault.selector, false);
        }
    }

    /// @notice Write a line on a registered vault, inside every limit of that vault.
    /// @dev The room mirrors the limits that belong to the vault alone. The
    ///      protocol-wide cedant ceiling is deliberately left out of it, so that
    ///      when the cedant is at the ceiling it is the allocator that refuses,
    ///      and the refusal is counted.
    function allocateOnRegisteredVault(uint256 vaultSeed, uint256 pidSeed, uint256 amountSeed) external {
        address[] memory vaults = factory.getVaults();
        uint256 total = portfolios.nextPortfolioId();
        if (vaults.length == 0 || total == 0) return;

        (InsuranceVault v, uint256 pid, uint256 room) = _firstWithRoom(vaults, total, vaultSeed, pidSeed, 0);
        if (room == 0) {
            _record(this.allocateOnRegisteredVault.selector, false);
            return;
        }
        // Half the time the whole room, otherwise any part of it. Lines that take
        // what a vault allows are what bring a cedant to the protocol ceiling
        // within a run; small ones alone would leave it out of reach.
        uint256 amount = _chance(amountSeed, 5_000) ? room : _bounded(amountSeed, 1, room);

        if (_propose(address(v), pid, amount)) {
            ghostRegisteredAllocations += 1;
            ghostRegisteredAllocated += amount;
            _record(this.allocateOnRegisteredVault.selector, true);
        } else {
            _record(this.allocateOnRegisteredVault.selector, false);
        }
    }

    /// @notice Negative perimeter: one unit past the protocol-wide cedant ceiling.
    /// @dev Attempted only when the amount fits every other limit of the vault:
    ///      a line refused for its size, or for the vault's own concentration,
    ///      would prove nothing about the ceiling. If it ever goes through, one
    ///      cedant holds more across the registry than the protocol allows.
    function allocatePastTheProtocolCeiling(uint256 vaultSeed, uint256 pidSeed) external {
        address[] memory vaults = factory.getVaults();
        uint256 total = portfolios.nextPortfolioId();
        uint256 ceiling = allocator.maxCedantExposure();
        if (vaults.length == 0 || total == 0 || ceiling == 0) return;

        // The first vault and portfolio, from the seeded ones on, where a line one
        // unit past the ceiling would still fit the vault's own limits.
        (InsuranceVault v, uint256 pid, uint256 over) = _firstWithRoom(vaults, total, vaultSeed, pidSeed, ceiling);
        if (over == 0) {
            _record(this.allocatePastTheProtocolCeiling.selector, false);
            return;
        }

        if (_propose(address(v), pid, over)) {
            protocolCeilingBreached = true;
            _record(this.allocatePastTheProtocolCeiling.selector, true);
        } else {
            _record(this.allocatePastTheProtocolCeiling.selector, false);
        }
    }

    /// @dev Proposes and executes a line with the allocator's key. Counts a
    ///      refusal that names the protocol ceiling, at either step.
    function _propose(address v, uint256 pid, uint256 amount) internal returns (bool written) {
        vm.prank(allocatorKey);
        try allocator.proposeAllocation(v, pid, amount) returns (uint256 proposalId) {
            vm.prank(allocatorKey);
            try allocator.executeAllocation(proposalId) {
                written = true;
            } catch (bytes memory err) {
                _noteRefusal(err);
            }
        } catch (bytes memory err) {
            _noteRefusal(err);
        }
    }

    function _noteRefusal(bytes memory err) internal {
        if (err.length >= 4 && bytes4(err) == VaultAllocator.VaultAllocator__CedantExposureCapExceeded.selector) {
            ghostProtocolCeilingRefusals += 1;
        }
    }

    /// @dev Walks the registered vaults and the portfolios from the seeded ones on
    ///      and returns the first pair with room. With `ceiling` zero the amount
    ///      returned is the room of the pair. With a ceiling, it is one unit more
    ///      than the cedant has left under it across the registry, and only a
    ///      pair whose own room allows that amount is returned. A portfolio is
    ///      picked by seed among so many that a blind draw would mostly land on
    ///      one that takes no line, and the run would never build exposure.
    function _firstWithRoom(address[] memory vaults, uint256 total, uint256 vaultSeed, uint256 pidSeed, uint256 ceiling)
        internal
        view
        returns (InsuranceVault v, uint256 pid, uint256 amount)
    {
        uint256 span = total > MAX_PORTFOLIOS_WALKED ? MAX_PORTFOLIOS_WALKED : total;
        for (uint256 i; i < vaults.length; ++i) {
            v = InsuranceVault(vaults[(vaultSeed % vaults.length + i) % vaults.length]);
            for (uint256 j; j < span; ++j) {
                pid = (pidSeed % total + j) % total;
                uint256 room = _roomOn(v, pid);
                if (room == 0) continue;
                if (ceiling == 0) return (v, pid, room);

                uint256 held = allocator.protocolCedantExposure(address(v), portfolios.getPortfolio(pid).cedant);
                uint256 over = ceiling >= held ? (ceiling - held) + 1 : 1;
                if (over <= room) return (v, pid, over);
            }
        }
        return (v, pid, 0);
    }

    /// @dev The most a registered vault may add to a portfolio by its own limits:
    ///      its capacity, the cover of the portfolio, the two percentage limits
    ///      and the absolute ceiling of a single portfolio. Zero when the
    ///      portfolio takes no line at all.
    function _roomOn(InsuranceVault v, uint256 pid) internal view returns (uint256 maxAlloc) {
        if (!portfolios.isAllocatable(pid)) return 0;
        maxAlloc = v.underwritingCapacity();
        if (maxAlloc == 0) return 0;

        uint256 base = allocator.investableBase(address(v));
        uint256 current = v.portfolioAllocation(pid);

        uint256 pLimit = base * allocator.maxPortfolioConcentrationBps() / 10_000;
        uint256 pCap = allocator.maxPortfolioExposure();
        if (pCap != 0 && pCap < pLimit) pLimit = pCap;
        if (current >= pLimit) return 0;
        if (pLimit - current < maxAlloc) maxAlloc = pLimit - current;

        PortfolioRegistry.Portfolio memory pf = portfolios.getPortfolio(pid);
        uint256 coverageRoom = pf.coverageLimit > current ? pf.coverageLimit - current : 0;
        if (coverageRoom < maxAlloc) maxAlloc = coverageRoom;

        uint256 cLimit = base * allocator.maxCedantConcentrationBps() / 10_000;
        uint256 cExp = allocator.cedantExposure(address(v), pf.cedant);
        if (cExp >= cLimit) return 0;
        if (cLimit - cExp < maxAlloc) maxAlloc = cLimit - cExp;
    }

    /// @notice Vaults the factory has registered, for the orchestrator.
    function registeredVaults() external view returns (address[] memory) {
        return factory.getVaults();
    }
}
