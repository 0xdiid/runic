// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {RendererV1} from "../src/RendererV1.sol";

contract RendererV1Test is Test {
    function test_TokenURIAppendsTheId() public {
        RendererV1 r = new RendererV1("https://play.example.com/api/character/");
        assertEq(r.tokenURI(7), "https://play.example.com/api/character/7");
        assertEq(r.tokenURI(0), "https://play.example.com/api/character/0");
    }
}
