// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Anchor} from "../src/Anchor.sol";
import {Names} from "../src/Names.sol";
import {BaseTest} from "./Base.t.sol";

contract AnchorTest is BaseTest {
    bytes32 constant WORLD = keccak256("example-world");
    bytes32 constant PACK = keccak256("pack");

    function post(uint64 epoch, uint64 start, uint64 end, bytes32 prev, bytes32 root) internal {
        vm.prank(poster);
        d.anchor.post(WORLD, epoch, start, end, prev, root, keccak256(abi.encode("journal", epoch)), PACK);
    }

    function test_FirstEpochRecordsEverything() public {
        bytes32 journal = keccak256(abi.encode("journal", uint64(1)));
        vm.expectEmit(true, true, false, true);
        emit Anchor.Anchored(WORLD, 1, 10, 99, "p0", "r1", journal, PACK, d.directory.hash());
        post(1, 10, 99, "p0", "r1");
        assertEq(
            abi.encode(d.anchor.latest(WORLD)),
            abi.encode(Anchor.Epoch(1, 10, 99, "p0", "r1", journal, PACK, d.directory.hash()))
        );

        post(2, 100, 199, "r1", "r2");
        assertEq(
            abi.encode(d.anchor.latest(WORLD)),
            abi.encode(
                Anchor.Epoch(
                    2, 100, 199, "r1", "r2", keccak256(abi.encode("journal", uint64(2))), PACK, d.directory.hash()
                )
            )
        );
    }

    function test_FirstEpochRanges() public {
        vm.expectRevert(abi.encodeWithSelector(Anchor.EmptyRange.selector, 10, 9));
        post(1, 10, 9, 0, "r1");
        post(1, 5, 5, 0, "r1");
        assertEq(d.anchor.latest(WORLD).endTick, 5, "a single tick is a range");
    }

    /// One post can move a world's tick by at most MAX_EPOCH_TICKS, and never to the last tick, so no
    /// post (even from a leaked key) leaves the next epoch unpostable.
    function test_RangesAreBounded() public {
        uint64 max = d.anchor.MAX_EPOCH_TICKS();
        vm.expectRevert(abi.encodeWithSelector(Anchor.RangeTooLong.selector, 0, max));
        post(1, 0, max, 0, "r1");
        vm.expectRevert(abi.encodeWithSelector(Anchor.RangeTooLong.selector, type(uint64).max - 1, type(uint64).max));
        post(1, type(uint64).max - 1, type(uint64).max, 0, "r1");
        post(1, 0, max - 1, 0, "r1");
        post(2, max, max, "r1", "r2");
    }

    /// A world's first epoch cannot start so late that the next one has no ticks left.
    function test_FirstEpochStartsLowEnough() public {
        uint64 maxFirst = d.anchor.MAX_FIRST_TICK();
        vm.expectRevert(abi.encodeWithSelector(Anchor.FirstTickTooHigh.selector, maxFirst, type(uint64).max - 1));
        post(1, type(uint64).max - 1, type(uint64).max - 1, 0, "r1");
        post(1, maxFirst, maxFirst, 0, "r1");
        post(2, maxFirst + 1, maxFirst + 1, "r1", "r2");
    }

    function test_EpochsChain() public {
        post(1, 0, 99, bytes32(0), "r1");
        vm.expectRevert(abi.encodeWithSelector(Anchor.TickOutOfOrder.selector, 100, 101));
        post(2, 101, 199, "r1", "r2");
        vm.expectRevert(abi.encodeWithSelector(Anchor.PrevRootMismatch.selector, bytes32("r1"), bytes32("rX")));
        post(2, 100, 199, "rX", "r2");
        post(2, 100, 199, "r1", "r2");
        assertEq(d.anchor.latest(WORLD).epoch, 2);

        vm.expectRevert(abi.encodeWithSelector(Anchor.EpochOutOfOrder.selector, 3, 4));
        post(4, 200, 299, "r2", "r4");
        vm.expectRevert(abi.encodeWithSelector(Anchor.EpochOutOfOrder.selector, 3, 2));
        post(2, 200, 299, "r2", "r3");
        vm.expectRevert(abi.encodeWithSelector(Anchor.TickOutOfOrder.selector, 200, 201));
        post(3, 201, 299, "r2", "r3");
        vm.expectRevert(abi.encodeWithSelector(Anchor.PrevRootMismatch.selector, bytes32("r2"), bytes32("rX")));
        post(3, 200, 299, "rX", "r3");
    }

    function test_OnlyTheNamedPosterPosts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Anchor.NotPoster.selector, alice));
        d.anchor.post(WORLD, 1, 0, 99, 0, "r1", 0, PACK);

        // The council rotates the poster's key without touching the log.
        post(1, 0, 99, bytes32(0), "r1");
        address next = makeAddr("next poster");
        council(address(d.directory), abi.encodeCall(d.directory.set, (Names.ANCHOR_POSTER, next)));
        vm.prank(poster);
        vm.expectRevert(abi.encodeWithSelector(Anchor.NotPoster.selector, poster));
        d.anchor.post(WORLD, 2, 100, 199, "r1", "r2", 0, PACK);
        vm.prank(next);
        d.anchor.post(WORLD, 2, 100, 199, "r1", "r2", 0, PACK);
        assertEq(d.anchor.latest(WORLD).directoryHash, d.directory.hash(), "the record names the new Directory");
    }

    function test_WorldsAreIndependent() public {
        post(1, 0, 99, bytes32(0), "r1");
        vm.prank(poster);
        d.anchor.post(keccak256("other"), 1, 5000, 5099, 0, "o1", 0, PACK);
        assertEq(d.anchor.latest(WORLD).newRoot, "r1");
        assertEq(d.anchor.latest(keccak256("other")).newRoot, "o1");
    }

    function test_PostGasStaysCheap() public {
        post(1, 0, 99, bytes32(0), "r1");
        assertLt(vm.lastCallGas().gasTotalUsed, 200_000, "first epoch");
        post(2, 100, 199, "r1", "r2");
        // Measured on main at 31010f257 with `forge test --gas-report` (2026-10-31): 112,803 at the median
        // after the first epoch (Directory.hash() alone is about 35,000) and 203,579 for the first. The
        // bound is that measurement with a 15 percent margin; cheapening the post is a contract change.
        assertLt(vm.lastCallGas().gasTotalUsed, 130_000, "each epoch after");
    }
}
