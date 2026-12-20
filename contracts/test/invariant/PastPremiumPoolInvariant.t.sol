// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";

import {DeployStack} from "../../script/DeployStack.s.sol";
import {DeployRedemptionQueue} from "../../script/DeployRedemptionQueue.s.sol";
import {ComplianceRegistry} from "../../src/ComplianceRegistry.sol";
import {InsuranceVault} from "../../src/InsuranceVault.sol";
import {RedemptionQueue} from "../../src/RedemptionQueue.sol";
import {PastPremiumPool} from "../../src/PastPremiumPool.sol";
import {PortfolioRegistry} from "../../src/PortfolioRegistry.sol";
import {PremiumDistributor} from "../../src/PremiumDistributor.sol";
import {VaultAllocator} from "../../src/VaultAllocator.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {ClaimManager} from "../../src/ClaimManager.sol";

/// @title PastPremiumPoolHandler
/// @author Anton Carlo Santoro
/// @notice Drives a real vault through a cover: investors come, go, trade shares
///         and queue for the exit; the cedant pays premium early, late and after
///         the end; anybody starts payments, one address or many; the Sentinel
///         blocks and unblocks; time passes.
/// @dev Every action does what its name says or nothing; the counters say which
///      states were reached.
contract PastPremiumPoolHandler is Test {
    InsuranceVault public vault;
    RedemptionQueue public queue;
    PastPremiumPool public pool;
    PremiumDistributor public distributor;
    ComplianceRegistry public compliance;
    MockUSDC public usdc;
    address public cedant;
    address public sentinel;
    address public keeper;
    uint256 public portfolioId;
    uint256 public coverEnd;
    address[] public lps;

    /// @dev Every invariant asks the pool about every amount set aside and every
    ///      investor, after every action: past this many, premiums and claims
    ///      stop, so that a run stays a matter of seconds.
    uint256 public constant MAX_SET_ASIDES = 10;

    // --- What was reached ---
    uint256 public premiums;
    uint256 public premiumsWithAPastPart;
    uint256 public premiumsAfterTheEnd;
    uint256 public payments;
    uint256 public batches;
    uint256 public blocks;
    uint256 public refusedWhileBlocked;
    uint256 public exits;
    uint256 public transfers;
    uint256 public notices;

    // --- What was seen ---
    /// @dev id => holder => USDC the pool sent it.
    mapping(uint256 => mapping(address => uint256)) public received;
    /// @dev id => holder => times the pool sent it something.
    mapping(uint256 => mapping(address => uint256)) public timesPaid;
    /// @dev A payment that did not land whole on the address it was for.
    uint256 public paymentsGoneAstray;
    /// @dev A blocked address that received something.
    uint256 public paidWhileBlocked;
    /// @dev A premium after which the vault's value was not what it was before.
    uint256 public jumps;

    // --- Claims ---
    ClaimManager public claims;
    address public committee;
    uint256 public claimsPaid;
    uint256 public claimsWithSomethingKept;
    uint256 public claimsKeptWhole;
    /// @dev A claim that paid the cedant anything but the claim less what it owed.
    uint256 public claimsMispaid;
    /// @dev A claim after which what the cedant owed had not fallen by what was kept.
    uint256 public offsetsNotBooked;

    constructor(
        InsuranceVault vault_,
        RedemptionQueue queue_,
        PastPremiumPool pool_,
        PremiumDistributor distributor_,
        ComplianceRegistry compliance_,
        MockUSDC usdc_,
        address[] memory lps_
    ) {
        vault = vault_;
        queue = queue_;
        pool = pool_;
        distributor = distributor_;
        compliance = compliance_;
        usdc = usdc_;
        lps = lps_;
    }

    /// @dev Set once by the test: who acts, and on which cover.
    function setCover(address cedant_, address sentinel_, address keeper_, uint256 portfolioId_, uint256 coverEnd_)
        external
    {
        cedant = cedant_;
        sentinel = sentinel_;
        keeper = keeper_;
        portfolioId = portfolioId_;
        coverEnd = coverEnd_;
    }

    /// @dev Set once by the test: who decides claims.
    function setClaims(ClaimManager claims_, address committee_) external {
        claims = claims_;
        committee = committee_;
    }

    /// @dev The cedant files a claim for a loss now, the committee approves it
    ///      and it is paid. A claim the vault cannot reserve is rejected, so that
    ///      none is left holding the exits.
    function payClaim(uint256 amount) external {
        if (pool.setAsideCount() >= MAX_SET_ASIDES) return;
        amount = bound(amount, 1e6, 20_000e6);
        vm.prank(cedant);
        try claims.submitClaim(
            address(vault),
            portfolioId,
            amount,
            ClaimManager.ClaimType.PARAMETRIC,
            keccak256("e"),
            uint64(block.timestamp)
        ) returns (
            uint256 claimId
        ) {
            skip(claims.PARAMETRIC_CHALLENGE_WINDOW() + 1);
            vm.startPrank(committee);
            try claims.approveClaim(claimId, amount) {}
            catch {
                claims.rejectClaim(claimId, "not reservable");
                vm.stopPrank();
                return;
            }
            vm.stopPrank();
            uint256 owed = distributor.premiumOwed(portfolioId);
            uint256 kept = owed < amount ? owed : amount;
            uint256 before = usdc.balanceOf(cedant);
            claims.executeClaim(claimId);
            // What reaches the cedant in cash bears the claims fee; what is kept as premium does not.
            uint256 cash = amount - kept;
            uint256 fee = (cash * claims.claimsFeeBps() + 9_999) / 10_000;
            if (usdc.balanceOf(cedant) - before != cash - fee) claimsMispaid++;
            if (distributor.premiumOwed(portfolioId) != owed - kept) offsetsNotBooked++;
            claimsPaid++;
            if (kept != 0) claimsWithSomethingKept++;
            if (kept == amount) claimsKeptWhole++;
        } catch {}
    }

    function lpCount() external view returns (uint256) {
        return lps.length;
    }

    // --- Actions ---

    function pass(uint256 time) external {
        skip(bound(time, 1 hours, 40 days));
    }

    function deposit(uint256 who, uint256 amount) external {
        address lp = lps[who % lps.length];
        amount = bound(amount, 1e6, 500_000e6);
        if (compliance.isBlocked(lp) || amount > vault.maxDeposit(lp)) return;
        usdc.mint(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();
    }

    function exit(uint256 who, uint256 shares) external {
        address lp = lps[who % lps.length];
        uint256 most = vault.maxRedeem(lp);
        if (most == 0) return;
        shares = bound(shares, 1, most);
        vm.prank(lp);
        vault.redeem(shares, lp, lp);
        exits++;
    }

    function transfer(uint256 from, uint256 to, uint256 shares) external {
        address a = lps[from % lps.length];
        address b = lps[to % lps.length];
        uint256 held = vault.balanceOf(a);
        if (held == 0 || compliance.isBlocked(a) || compliance.isBlocked(b)) return;
        shares = bound(shares, 1, held);
        vm.prank(a);
        vault.transfer(b, shares);
        transfers++;
    }

    function giveNotice(uint256 who, uint256 shares) external {
        address lp = lps[who % lps.length];
        uint256 held = vault.balanceOf(lp);
        if (held == 0) return;
        shares = bound(shares, 1, held);
        vm.startPrank(lp);
        vault.approve(address(queue), shares);
        try queue.requestRedemption(shares) {
            notices++;
        } catch {}
        vm.stopPrank();
    }

    function settle() external {
        if (queue.exitsHeld()) return;
        uint256 matures = queue.currentEpochMaturesAt();
        if (block.timestamp < matures) vm.warp(matures);
        vm.prank(keeper);
        queue.settleEpoch();
    }

    /// @dev The cedant pays. Before the end part of it is for days gone; after
    ///      the end all of it is. The vault's value must not move either way.
    function payPremium(uint256 gross) external {
        if (pool.setAsideCount() >= MAX_SET_ASIDES) return;
        gross = bound(gross, 1e6, 300_000e6);
        uint256 count = pool.setAsideCount();
        uint256 assetsBefore = vault.totalAssets();
        usdc.mint(cedant, gross);
        vm.startPrank(cedant);
        usdc.approve(address(distributor), gross);
        try distributor.receivePremium(portfolioId, gross) {
            premiums++;
            if (pool.setAsideCount() > count) premiumsWithAPastPart++;
            if (block.timestamp >= coverEnd) premiumsAfterTheEnd++;
            if (vault.totalAssets() != assetsBefore) jumps++;
        } catch {
            // Refused: the cedant keeps its money, which plays no part here.
        }
        vm.stopPrank();
    }

    function pay(uint256 id, uint256 who, uint256 caller) external {
        uint256 count = pool.setAsideCount();
        if (count == 0) return;
        id = id % count;
        address lp = lps[who % lps.length];
        bool blocked = compliance.isBlocked(lp);
        uint256 before = usdc.balanceOf(lp);
        vm.prank(lps[caller % lps.length]);
        try pool.pay(id, lp) returns (uint256 amount) {
            _landed(id, lp, before, amount);
            if (blocked) paidWhileBlocked++;
            payments++;
        } catch {
            if (blocked) refusedWhileBlocked++;
        }
    }

    function payEverybody(uint256 id) external {
        uint256 count = pool.setAsideCount();
        if (count == 0) return;
        id = id % count;
        uint256[] memory before = new uint256[](lps.length);
        bool[] memory blocked = new bool[](lps.length);
        for (uint256 i = 0; i < lps.length; i++) {
            before[i] = usdc.balanceOf(lps[i]);
            blocked[i] = compliance.isBlocked(lps[i]);
        }
        uint256 total = pool.payMany(id, lps);
        uint256 seen;
        for (uint256 i = 0; i < lps.length; i++) {
            uint256 got = usdc.balanceOf(lps[i]) - before[i];
            if (got != 0) {
                _landed(id, lps[i], before[i], got);
                if (blocked[i]) paidWhileBlocked++;
            }
            seen += got;
        }
        if (seen != total) paymentsGoneAstray++;
        batches++;
    }

    function setBlocked(uint256 who, bool blocked) external {
        address lp = lps[who % lps.length];
        if (compliance.isBlocked(lp) == blocked) return;
        vm.prank(sentinel);
        compliance.setBlocked(lp, blocked);
        if (blocked) blocks++;
    }

    function _landed(uint256 id, address lp, uint256 before, uint256 amount) internal {
        if (usdc.balanceOf(lp) - before != amount || amount == 0) paymentsGoneAstray++;
        received[id][lp] += amount;
        timesPaid[id][lp]++;
    }
}

/// @title PastPremiumPoolInvariantTest
/// @author Anton Carlo Santoro
/// @notice What must hold of the premium of days already covered, whatever the
///         investors, the cedant, the Sentinel and whoever starts the payments do.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 100
/// forge-config: default.invariant.fail-on-revert = true
contract PastPremiumPoolInvariantTest is StdInvariant, Test {
    /// @dev Anvil default key #0: a publicly known test key.
    uint256 internal constant ANVIL_PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    PastPremiumPoolHandler internal handler;
    PastPremiumPool internal pool;
    PremiumDistributor internal distributor;
    InsuranceVault internal vault;
    MockUSDC internal usdc;
    address[] internal lps;
    address internal syndicate = makeAddr("syndicate");
    address internal sentinel = makeAddr("sentinel");
    address internal keeper = makeAddr("keeper");
    address internal company = makeAddr("company");
    address internal kycOperator = makeAddr("kycOperator");
    address internal committee = makeAddr("committee");
    DeployRedemptionQueue internal deploy;
    DeployStack internal stack;
    ComplianceRegistry internal compliance;

    function setUp() public {
        vm.warp(1_800_000_000);
        address governance = vm.addr(ANVIL_PK);
        deploy = new DeployRedemptionQueue();
        deploy.runWithRoles(
            ANVIL_PK,
            false,
            7 days,
            DeployStack.RoleConfig({
                owner: governance,
                curator: syndicate,
                sentinel: sentinel,
                committee: committee,
                allocatorBot: keeper,
                oracleNode: makeAddr("oracleNode"),
                cedant: company,
                kycOperator: kycOperator
            })
        );
        stack = deploy.stack();
        pool = stack.pastPremiumPool();
        distributor = stack.distributor();
        vault = stack.vault();
        usdc = stack.usdc();
        compliance = stack.compliance();

        vm.startPrank(kycOperator);
        for (uint256 i = 0; i < 4; i++) {
            address lp = makeAddr(string.concat("lp", vm.toString(i)));
            lps.push(lp);
            compliance.setWhitelist(lp, true);
            compliance.setKycExpiry(lp, uint64(block.timestamp + 3650 days));
        }
        vm.stopPrank();

        // One investor is in from the first day, so that the cover has a holder.
        usdc.mint(lps[0], 200_000e6);
        vm.startPrank(lps[0]);
        usdc.approve(address(vault), 200_000e6);
        vault.deposit(200_000e6, lps[0]);
        vm.stopPrank();

        uint256 coverEnd = block.timestamp + 360 days;
        uint256 id = _portfolioOnRisk(coverEnd);

        handler = new PastPremiumPoolHandler(vault, deploy.queue(), pool, distributor, compliance, usdc, lps);
        handler.setCover(company, sentinel, keeper, id, coverEnd);
        ClaimManager claimManager = stack.claimManager();
        handler.setClaims(claimManager, committee);
        vm.prank(governance);
        claimManager.setParametricEligible(id, true);
        bytes4[] memory selectors = new bytes4[](12);
        selectors[11] = handler.payClaim.selector;
        selectors[0] = handler.pass.selector;
        selectors[1] = handler.deposit.selector;
        selectors[2] = handler.exit.selector;
        selectors[3] = handler.transfer.selector;
        selectors[4] = handler.giveNotice.selector;
        selectors[5] = handler.settle.selector;
        selectors[6] = handler.payPremium.selector;
        selectors[7] = handler.pay.selector;
        selectors[8] = handler.payEverybody.selector;
        selectors[9] = handler.setBlocked.selector;
        selectors[10] = handler.pass.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @dev A portfolio of the company, on risk until `coverEnd`, bound to the
    ///      vault, which writes a line on it.
    function _portfolioOnRisk(uint256 coverEnd) internal returns (uint256 id) {
        PortfolioRegistry portfolios = stack.portfolioRegistry();
        VaultAllocator allocator = stack.allocator();
        vm.prank(company);
        id = portfolios.submitPortfolio(
            PortfolioRegistry.SubmissionParams({
                name: "EU Property CAT",
                metadataURI: "ipfs://x",
                documentHash: keccak256("d"),
                lineOfBusiness: "Property CAT",
                jurisdiction: "EU",
                structureType: PortfolioRegistry.StructureType.QUOTA_SHARE,
                coverageLimit: 2_000_000e6,
                cededPremium: 120_000e6,
                inceptionTime: uint64(block.timestamp),
                expiryTime: uint64(coverEnd)
            })
        );
        vm.startPrank(syndicate);
        portfolios.startReview(id);
        portfolios.approvePortfolio(id, 6_500);
        portfolios.activatePortfolio(id);
        distributor.setPortfolioVault(id, address(vault));
        vm.stopPrank();
        vm.startPrank(keeper);
        allocator.executeAllocation(allocator.proposeAllocation(address(vault), id, 50_000e6));
        vm.stopPrank();
    }

    /// @notice The pool holds what was set aside and not yet paid: no more went
    ///         out than came in, and nothing came in by another door.
    function invariant_thePoolHoldsWhatItHasNotPaid() public view {
        assertEq(usdc.balanceOf(address(pool)), pool.totalSetAside() - pool.totalPaid());
        assertLe(pool.totalPaid(), pool.totalSetAside());
    }

    /// @notice Of each amount set aside, what was paid is never more than the
    ///         amount, and is what the addresses were seen to receive.
    function invariant_noAmountIsPaidBeyondItself() public view {
        uint256 count = pool.setAsideCount();
        uint256 setAside;
        uint256 paid;
        for (uint256 id = 0; id < count; id++) {
            PastPremiumPool.SetAside memory s = pool.getSetAside(id);
            assertLe(s.paid, s.amount);
            assertLe(s.to, block.timestamp);
            assertLt(s.from, s.to);
            uint256 seen;
            for (uint256 i = 0; i < lps.length; i++) {
                seen += handler.received(id, lps[i]);
            }
            assertEq(seen, s.paid);
            setAside += s.amount;
            paid += s.paid;
        }
        assertEq(setAside, pool.totalSetAside());
        assertEq(paid, pool.totalPaid());
        assertEq(distributor.pastPremium(handler.portfolioId()), setAside);
    }

    /// @notice Nobody is paid twice for the same amount, and the mark says so
    ///         exactly for who was paid.
    function invariant_nobodyIsPaidTwice() public view {
        uint256 count = pool.setAsideCount();
        for (uint256 id = 0; id < count; id++) {
            for (uint256 i = 0; i < lps.length; i++) {
                uint256 times = handler.timesPaid(id, lps[i]);
                assertLe(times, 1);
                assertEq(pool.paidTo(id, lps[i]), times == 1);
                if (times == 1) assertEq(pool.owedTo(id, lps[i]), 0);
            }
        }
    }

    /// @notice What is still owed is in the pool: everybody can be paid.
    function invariant_whatIsOwedIsThere() public view {
        uint256 count = pool.setAsideCount();
        uint256 owed;
        for (uint256 id = 0; id < count; id++) {
            PastPremiumPool.SetAside memory s = pool.getSetAside(id);
            uint256 owedOfThis;
            for (uint256 i = 0; i < lps.length; i++) {
                owedOfThis += pool.owedTo(id, lps[i]);
            }
            assertLe(owedOfThis, s.amount - s.paid);
            owed += owedOfThis;
        }
        assertLe(owed, usdc.balanceOf(address(pool)));
    }

    /// @notice Every payment landed whole on the address it was for, no blocked
    ///         address received anything, and no premium moved the vault's value.
    function invariant_paymentsGoWhereTheyAreOwed() public view {
        assertEq(handler.paymentsGoneAstray(), 0);
        assertEq(handler.paidWhileBlocked(), 0);
        assertEq(handler.jumps(), 0);
    }

    /// @notice A cedant is paid a claim less the premium it owes, never more;
    ///         what is kept is booked as premium received; the ClaimManager
    ///         holds nothing.
    function invariant_aClaimIsPaidLessWhatIsOwed() public view {
        assertEq(handler.claimsMispaid(), 0);
        assertEq(handler.offsetsNotBooked(), 0);
        assertEq(usdc.balanceOf(address(stack.claimManager())), 0);
        assertLe(distributor.premiumOffset(handler.portfolioId()), 120_000e6);
    }

    /// @notice The distributor keeps only fees it could not send.
    function invariant_nothingParksInTheDistributor() public view {
        assertEq(
            usdc.balanceOf(address(distributor)),
            distributor.accruedProtocolFees() + distributor.accruedUnderwritingFees()
        );
    }

    /// @notice The handler reaches the states the invariants are about: a run on
    ///         an empty pool would prove nothing.
    function test_theHandlerReachesTheStates() public {
        handler.deposit(1, 100_000e6);
        handler.pass(40 days);
        handler.pass(40 days);
        handler.transfer(0, 2, 50_000e18);
        handler.payClaim(15_000e6);
        handler.payPremium(60_000e6);
        handler.setBlocked(1, true);
        handler.pay(0, 1, 3);
        handler.pay(0, 0, 3);
        handler.payEverybody(0);
        handler.setBlocked(1, false);
        handler.giveNotice(2, 10_000e18);
        for (uint256 i = 0; i < 8; i++) {
            handler.pass(40 days);
        }
        handler.settle();
        handler.payPremium(30_000e6);
        handler.payEverybody(1);
        handler.payEverybody(0);

        assertEq(handler.claimsPaid(), 1);
        assertEq(handler.claimsKeptWhole(), 1);
        assertEq(handler.premiums(), 2);
        assertEq(handler.premiumsWithAPastPart(), 2);
        assertEq(handler.premiumsAfterTheEnd(), 1);
        assertGe(handler.payments(), 1);
        assertEq(handler.batches(), 3);
        assertEq(handler.refusedWhileBlocked(), 1);
        assertGe(handler.transfers(), 1);
        assertEq(handler.notices(), 1);
        assertGt(pool.totalPaid(), 0);
        invariant_thePoolHoldsWhatItHasNotPaid();
        invariant_noAmountIsPaidBeyondItself();
        invariant_nobodyIsPaidTwice();
        invariant_whatIsOwedIsThere();
        invariant_paymentsGoWhereTheyAreOwed();
        invariant_nothingParksInTheDistributor();
        invariant_aClaimIsPaidLessWhatIsOwed();
    }
}
