// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.30;

import {IERC20,SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// Single market. One lot is one raw unit of base. A tick is one raw unit of quote.
contract OrderBook is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    IERC20 public immutable base;
    IERC20 public immutable quote;
    uint256 public constant MAX_FILLS = 32;
    enum Policy { GTC, IOC, POST }
    struct Wallet { uint256 freeBase; uint256 freeQuote; uint256 heldBase; uint256 heldQuote; }
    struct Level { uint64 head; uint64 tail; uint128 volume; }
    struct Order { address owner; bool bid; uint8 price; uint64 left; uint64 prev; uint64 next; }
    mapping(address => Wallet) public wallets;
    mapping(uint64 => Order) public orders;
    mapping(bool => mapping(uint8 => Level)) public levels;
    mapping(address => mapping(bytes32 => uint64)) public clientOrders;
    mapping(bool => uint256) private active;
    uint64 public sequence;
    error Invalid();
    error Crossing();
    error FillLimit();
    error Duplicate();
    error NotOwner();
    error Funds();
    event Accepted(uint64 indexed id,address indexed owner,bytes32 indexed clientId,bool bid,uint8 price,uint64 lots);
    event Fill(uint64 indexed maker,uint64 indexed taker,uint8 price,uint64 lots);
    event Cancelled(uint64 indexed id,uint64 lots);
    event TransferBalance(address indexed owner,bool isBase,bool deposit,uint256 amount);

    constructor(IERC20 b,IERC20 q) {
        if (address(b)==address(q) || address(b).code.length==0 || address(q).code.length==0) revert Invalid();
        base=b;
        quote=q;
    }

    function deposit(bool isBase,uint256 amount) external nonReentrant {
        if (amount==0) revert Invalid();
        IERC20 token=isBase?base:quote;
        uint256 beforeBalance=token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender,address(this),amount);
        if (token.balanceOf(address(this))!=beforeBalance+amount) revert Invalid();
        if (isBase) wallets[msg.sender].freeBase+=amount;
        else wallets[msg.sender].freeQuote+=amount;
        emit TransferBalance(msg.sender,isBase,true,amount);
    }

    function withdraw(bool isBase,uint256 amount) external nonReentrant {
        if (amount==0) revert Invalid();
        if (isBase) wallets[msg.sender].freeBase-=amount;
        else wallets[msg.sender].freeQuote-=amount;
        (isBase?base:quote).safeTransfer(msg.sender,amount);
        emit TransferBalance(msg.sender,isBase,false,amount);
    }

    function best(bool bid) public view returns (uint8) {
        uint256 mask=active[bid];
        if (mask==0) return 0;
        // Isolate the lowest set bit on the ask side.
        return uint8(Math.log2(bid?mask:mask & (~mask+1)));
    }

    function place(bytes32 clientId,bool bid,uint8 price,uint64 lots,Policy policy,uint256 deadline)
        external nonReentrant returns(uint64 id)
    {
        if (price==0 || lots==0 || block.timestamp>deadline || clientId==0) revert Invalid();
        if (clientOrders[msg.sender][clientId]!=0) revert Duplicate();
        id=++sequence;
        clientOrders[msg.sender][clientId]=id;
        emit Accepted(id,msg.sender,clientId,bid,price,lots);
        Wallet storage w=wallets[msg.sender];
        // Check the full limit exposure before matching. No external calls occur
        // during the sweep and a resting self-order stops it before settlement.
        if (bid?w.freeQuote<uint256(price)*lots:w.freeBase<lots) revert Funds();
        uint256 paid;
        uint64 left=lots;
        uint256 count;
        bool selfCross;
        while (left!=0) {
            uint8 p=best(!bid);
            if (p==0 || (bid?p>price:p<price)) break;
            if (policy==Policy.POST) revert Crossing();
            uint64 maker=levels[!bid][p].head;
            Order storage m=orders[maker];
            // Stop instead of skipping a resting order at a better price.
            if (m.owner==msg.sender) { selfCross=true; break; }
            if (++count>MAX_FILLS) revert FillLimit();
            uint64 qty=left<m.left?left:m.left;
            uint256 value=uint256(p)*qty;
            paid+=value;
            Wallet storage makerWallet=wallets[m.owner];
            if (bid) {
                makerWallet.heldBase-=qty;
                makerWallet.freeQuote+=value;
            } else {
                makerWallet.heldQuote-=value;
                makerWallet.freeBase+=qty;
            }
            emit Fill(maker,id,p,qty);
            left-=qty;
            m.left-=qty;
            levels[!bid][p].volume-=qty;
            if (m.left==0) _unlink(maker);
        }
        // Net the taker once. Only the resting remainder enters escrow.
        uint64 rest=(policy==Policy.IOC || selfCross)?0:left;
        uint64 filled=lots-left;
        if (bid) {
            uint256 lock=uint256(price)*rest;
            w.freeQuote-=paid+lock;
            if (lock!=0) w.heldQuote+=lock;
            if (filled!=0) w.freeBase+=filled;
        } else {
            w.freeBase-=filled+rest;
            if (rest!=0) w.heldBase+=rest;
            if (paid!=0) w.freeQuote+=paid;
        }
        if (rest!=0) {
            Level storage level=levels[bid][price];
            orders[id]=Order(msg.sender,bid,price,rest,level.tail,0);
            if (level.tail==0) level.head=id;
            else orders[level.tail].next=id;
            level.tail=id;
            level.volume+=rest;
            active[bid]|=uint256(1)<<price;
        } else if (left!=0) emit Cancelled(id,left);
    }

    function _unlock(address owner,bool bid,uint8 price,uint64 qty) private {
        Wallet storage w=wallets[owner];
        if (bid) {
            uint256 amount=uint256(price)*qty;
            w.heldQuote-=amount;
            w.freeQuote+=amount;
        } else {
            w.heldBase-=qty;
            w.freeBase+=qty;
        }
    }

    function cancel(uint64 id) external nonReentrant {
        Order storage o=orders[id];
        if (o.owner!=msg.sender) revert NotOwner();
        _unlock(msg.sender,o.bid,o.price,o.left);
        levels[o.bid][o.price].volume-=o.left;
        emit Cancelled(id,o.left);
        _unlink(id);
    }

    function _unlink(uint64 id) private {
        Order storage o=orders[id];
        Level storage level=levels[o.bid][o.price];
        if (o.prev!=0) orders[o.prev].next=o.next;
        else level.head=o.next;
        if (o.next!=0) orders[o.next].prev=o.prev;
        else level.tail=o.prev;
        if (level.head==0) active[o.bid]&=~(uint256(1)<<o.price);
        delete orders[id];
    }
}
