// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Directory} from "./Directory.sol";
import {Names} from "./Names.sol";

/// @title Anchor
/// @notice The Counting Stone: an append-only log of each world's validated epochs, so a third party
/// can replay the journal and check the posted roots. No owner and no upgrade path; a new record
/// format is a new contract under a new Directory name. Only the address the Directory names
/// `anchorPoster` may post, so the council can rotate the poster's key without breaking the log.
contract Anchor {
    struct Epoch {
        uint64 epoch;
        uint64 startTick;
        uint64 endTick;
        bytes32 prevRoot;
        bytes32 newRoot;
        bytes32 journalCommitment;
        bytes32 packHash;
        bytes32 directoryHash;
    }

    event Anchored(
        bytes32 indexed world,
        uint64 indexed epoch,
        uint64 startTick,
        uint64 endTick,
        bytes32 prevRoot,
        bytes32 newRoot,
        bytes32 journalCommitment,
        bytes32 packHash,
        bytes32 directoryHash
    );

    error NotPoster(address caller);
    error EpochOutOfOrder(uint64 expected, uint64 got);
    error TickOutOfOrder(uint64 expectedStart, uint64 got);
    error EmptyRange(uint64 startTick, uint64 endTick);
    error RangeTooLong(uint64 startTick, uint64 endTick);
    error FirstTickTooHigh(uint64 maxStart, uint64 got);
    error PrevRootMismatch(bytes32 expected, bytes32 got);

    /// @notice The most ticks one epoch may cover (a checkpoint is 100). With MAX_FIRST_TICK, bounds
    /// how far posts can move a world's tick, so even a leaked poster key cannot exhaust it and end the log.
    uint64 public constant MAX_EPOCH_TICKS = 1_000_000;
    /// @notice The latest tick a world's first epoch may start at.
    uint64 public constant MAX_FIRST_TICK = type(uint48).max;

    Directory public immutable directory;
    mapping(bytes32 world => Epoch) private _latest;

    constructor(Directory directory_) {
        directory = directory_;
    }

    /// @notice Records the next epoch of `world`. Epochs count from 1 and chain: each starts the tick
    /// after the last ended, from the root the last ended on. The Directory's hash at post time is
    /// recorded by the contract, not taken from the poster.
    function post(
        bytes32 world,
        uint64 epoch,
        uint64 startTick,
        uint64 endTick,
        bytes32 prevRoot,
        bytes32 newRoot,
        bytes32 journalCommitment,
        bytes32 packHash
    ) external {
        if (msg.sender != directory.get(Names.ANCHOR_POSTER)) revert NotPoster(msg.sender);
        Epoch storage last = _latest[world];
        if (epoch != last.epoch + 1) revert EpochOutOfOrder(last.epoch + 1, epoch);
        if (endTick < startTick) revert EmptyRange(startTick, endTick);
        if (endTick - startTick >= MAX_EPOCH_TICKS || endTick == type(uint64).max) {
            revert RangeTooLong(startTick, endTick);
        }
        // After the first epoch, each continues where the last ended.
        if (last.epoch != 0) {
            if (startTick != last.endTick + 1) revert TickOutOfOrder(last.endTick + 1, startTick);
            if (prevRoot != last.newRoot) revert PrevRootMismatch(last.newRoot, prevRoot);
        } else if (startTick > MAX_FIRST_TICK) {
            revert FirstTickTooHigh(MAX_FIRST_TICK, startTick);
        }
        bytes32 directoryHash = directory.hash();
        _latest[world] = Epoch(epoch, startTick, endTick, prevRoot, newRoot, journalCommitment, packHash, directoryHash);
        emit Anchored(world, epoch, startTick, endTick, prevRoot, newRoot, journalCommitment, packHash, directoryHash);
    }

    /// @notice The last epoch posted for `world`; all zero before the first.
    function latest(bytes32 world) external view returns (Epoch memory) {
        return _latest[world];
    }
}
