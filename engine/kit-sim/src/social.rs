//! Player-to-player input: account ranks, public chat, `::` commands, facing, admin teleport,
//! friends chat channels (`FriendsChatService`), friends and ignore lists and private messages.
//! Everything here runs inside the tick from journaled intents, so the validator replays it
//! like any other input.

use std::collections::{BTreeMap, BTreeSet};

use kit_core::TickContext;
use kit_protocol::players::PublicChat;
use kit_protocol::wire::{
    Channel, FriendAction, FriendEntry, FriendsChannel, FriendsChatAction, FriendsChatMember,
    IgnoreAction, IgnoreEntry, Intent, ResumeValue, ServerMessage, UI_TEXT_MAX_CHARS,
};
use serde_json::{Value, json};

use crate::content::Content;
use crate::store::{Store, StoreError};
use crate::world::{World, account_key};

/// `PlayerPermission`: the account ladder, from `accounts.permission_level`.
#[derive(
    Clone,
    Copy,
    Debug,
    Default,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    serde::Serialize,
    serde::Deserialize,
)]
pub enum Rank {
    #[default]
    Player,
    Moderator,
    Admin,
    Developer,
}

impl Rank {
    pub const ALL: [Rank; 4] = [Rank::Player, Rank::Moderator, Rank::Admin, Rank::Developer];

    pub fn as_str(self) -> &'static str {
        match self {
            Rank::Player => "player",
            Rank::Moderator => "moderator",
            Rank::Admin => "admin",
            Rank::Developer => "developer",
        }
    }

    pub fn parse(s: &str) -> Option<Rank> {
        let s = s.trim().to_lowercase();
        Self::ALL.into_iter().find(|r| r.as_str() == s)
    }
}

/// Marks a world entry that carries a rank; older journals start with the name length.
const ENTRY_V2: u8 = 0xff;
/// Marks a world entry that also carries the account id.
const ENTRY_V3: u8 = 0xfe;
/// Set in an entry's rank byte for a guest; older records never set it.
const GUEST_BIT: u8 = 0x80;

/// A parsed world entry record.
#[derive(Debug, PartialEq)]
pub struct Entry<'a> {
    pub rank: Rank,
    /// A guest account (no wallet sign-in), which content may keep to the starting room.
    pub guest: bool,
    /// The stable account id; `None` in records from before accounts had one.
    pub account: Option<u64>,
    pub name: String,
    pub frame: &'a [u8],
}

/// A world entry record: `[0xfe][rank][account id, u64 LE][name len][name][handshake frame]`,
/// or `[0xff][rank][name len][name][frame]` for an account without an id. A guest's rank byte
/// has `GUEST_BIT` set.
pub fn entry_record(
    name: &str,
    rank: Rank,
    guest: bool,
    account: Option<u64>,
    frame: &[u8],
) -> Vec<u8> {
    let name = name.as_bytes();
    let name = &name[..name.len().min(usize::from(ENTRY_V3 - 1))];
    let r = rank as u8 | if guest { GUEST_BIT } else { 0 };
    let mut bytes = match account {
        Some(id) => [&[ENTRY_V3, r][..], &id.to_le_bytes()].concat(),
        None => vec![ENTRY_V2, r],
    };
    bytes.push(name.len() as u8);
    bytes.extend_from_slice(name);
    bytes.extend_from_slice(frame);
    bytes
}

/// A world entry record's parts.
pub fn parse_entry(bytes: &[u8]) -> Option<Entry<'_>> {
    let (rank, guest, account, rest) = match bytes.split_first()? {
        (&v @ (ENTRY_V2 | ENTRY_V3), rest) => {
            let (&r, mut rest) = rest.split_first()?;
            let mut account = None;
            if v == ENTRY_V3 {
                let (id, more) = rest.split_at_checked(8)?;
                account = Some(u64::from_le_bytes(id.try_into().ok()?));
                rest = more;
            }
            let rank = *Rank::ALL.get(usize::from(r & !GUEST_BIT))?;
            (rank, r & GUEST_BIT != 0, account, rest)
        }
        _ => (Rank::Player, false, None, bytes),
    };
    let (&len, rest) = rest.split_first()?;
    let (name, frame) = rest.split_at_checked(usize::from(len))?;
    let name = String::from_utf8_lossy(name).into_owned();
    Some(Entry {
        rank,
        guest,
        account,
        name,
        frame,
    })
}

fn game(world: &mut World, id: u32, text: &str, chat_type: Option<i64>) {
    world.content.out(id).chat.push(ServerMessage::Chat {
        message_type: "game".into(),
        text: text.into(),
        from: None,
        prefix: None,
        player_id: None,
        chat_type,
        player_type: None,
    });
}

/// Shows a refusal as a game message and returns the receipt reason.
fn refuse(world: &mut World, id: u32, text: &str, reason: &str) -> Result<(), String> {
    game(world, id, text, None);
    Err(reason.into())
}

/// The checks every typed chat line passes: length, the rate limit, the game's word list (a
/// listed word is masked before content sees the line) and the content hook (a mute or a rewrite). Returns the line as it goes out and the speaker's player type.
fn checked(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    text: &str,
    content: &mut dyn Content,
) -> Result<(String, i64), String> {
    let social = world.rules.constants.social;
    if text.chars().count() > UI_TEXT_MAX_CHARS {
        refuse(
            world,
            id,
            "Your message is too long.",
            "chat over the length limit",
        )?;
    }
    let tick = ctx.tick;
    if crate::operator::muted(world, id, tick) {
        refuse(world, id, "You are muted.", "muted")?;
    }
    let p = world.players.get_mut(&id).expect("live player");
    p.chat_ticks.retain(|&t| t + social.chat_window > tick);
    if p.chat_ticks.len() >= social.chat_burst {
        let text = "You're sending messages too quickly.";
        refuse(world, id, text, "chat over the rate limit")?;
    }
    world
        .players
        .get_mut(&id)
        .expect("live player")
        .chat_ticks
        .push(tick);
    let words = world.rules.words.clone();
    let text = words.mask(text);
    if matches!(text, std::borrow::Cow::Owned(_)) {
        // The server counts these per speaker and alerts on repeats.
        let name = world.players[&id].name.clone();
        world.content.logs.push(("words".into(), name));
    }
    match content.on_public_chat(world, ctx, id, &text) {
        Ok((rewritten, player_type)) => {
            Ok((rewritten.unwrap_or_else(|| text.into_owned()), player_type))
        }
        Err(why) => {
            game(world, id, &why, None);
            Err(why)
        }
    }
}

/// `chat`: a `::` command, a friends chat line or a public line queued for the speaker's
/// sync update.
pub(crate) fn chat(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    channel: Channel,
    text: &str,
    (colour, effects, pattern): (u8, u8, Option<&[u8]>),
    content: &mut dyn Content,
) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("empty chat".into());
    }
    if channel == Channel::Public
        && text.chars().count() <= UI_TEXT_MAX_CHARS
        && let Some(cmd) = text.strip_prefix("::")
    {
        return command(world, ctx, id, cmd, content);
    }
    let (text, player_type) = checked(world, ctx, id, text, content)?;
    let text = text.as_str();
    if channel == Channel::Friends {
        return friends_message(world, id, text, player_type);
    }
    // As chatHandler: effects 0..=5, colours 0..=20, a pattern only of the colour's length.
    let colour = if colour > 20 { 0 } else { colour };
    let effects = if effects > 5 { 0 } else { effects };
    let extra = if (13..=20).contains(&colour) {
        usize::from(colour - 12)
    } else {
        0
    };
    let pattern = pattern.filter(|p| extra > 0 && p.len() == extra);
    let colour = if extra > 0 && pattern.is_none() {
        0
    } else {
        colour
    };
    world.public_chat.push(PublicChat {
        player_id: Some(i64::from(id)),
        text: Some(text.into()),
        player_type: Some(player_type),
        color_id: Some(i64::from(colour)),
        effect_id: Some(i64::from(effects)),
        auto_chat: false,
        pattern: pattern.map(|p| p.iter().map(|&b| i64::from(b)).collect()),
    });
    Ok(())
}

/// `PhraseChat`: content resolves the phrase to its text, which then goes out as a typed
/// line would, without the `::` commands.
pub(crate) fn phrase_chat(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    channel: Channel,
    (phrase, args): (u32, &[i32]),
    content: &mut dyn Content,
) -> Result<(), String> {
    let Some(text) = content.resolve_chat_phrase(world, ctx, id, phrase, args) else {
        return Err("unknown phrase".into());
    };
    if text.trim().starts_with("::") {
        return Err("a phrase is not a command".into());
    }
    chat(world, ctx, id, channel, &text, (0, 0, None), content)
}

/// This tick's public chat for player sync: each player's oldest queued line. A player sync
/// update holds one line, so a burst shows one line per tick, in order, as in OSRS.
pub(crate) fn take_public_chat(world: &mut World) -> Vec<PublicChat> {
    let mut seen = BTreeSet::new();
    let (now, later): (Vec<_>, Vec<_>) = std::mem::take(&mut world.public_chat)
        .into_iter()
        .filter(|c| {
            c.player_id
                .and_then(|i| u32::try_from(i).ok())
                .is_some_and(|i| world.players.contains_key(&i))
        })
        .partition(|c| seen.insert(c.player_id));
    world.public_chat = later;
    now
}

/// `::cmd args`: lowercased, checked against the binding's rank (developer when there is no
/// binding, as `getChatCommandPermission`), then dispatched to content.
fn command(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    cmd: &str,
    content: &mut dyn Content,
) -> Result<(), String> {
    let cmd = cmd.trim().to_lowercase();
    let mut parts = cmd.split_whitespace().map(str::to_string);
    let root = parts.next().unwrap_or_default();
    let args: Vec<String> = parts.collect();
    let declared = content.command_rank(&root);
    let required = declared.unwrap_or(Rank::Developer);
    if world.players[&id].rank < required {
        let text = format!("You need {} permission to use ::{root}.", required.as_str());
        game(world, id, &text, None);
        return Err(format!("::{root} needs {}", required.as_str()));
    }
    if declared.is_none() {
        return Err(format!("no command ::{root}"));
    }
    content.on_command(world, ctx, id, &root, &args)
}

/// `face`: turn toward a tile for the next sync, unless moving or interacting.
pub(crate) fn face(world: &mut World, id: u32, x: i32, y: i32) -> Result<(), String> {
    let busy = world
        .content
        .players
        .get(&id)
        .is_some_and(|c| c.interaction.is_some() || c.approach.is_some());
    let p = world.players.get_mut(&id).expect("live player");
    if busy
        || p.actor.has_path()
        || p.pending_walk.is_some()
        || p.interaction != -1
        || p.npc_combat.is_some()
    {
        return Err("moving or interacting".into());
    }
    let rot = crate::views::face_angle((p.actor.sub_x(), p.actor.sub_y()), (x, y));
    p.face(rot);
    Ok(())
}

/// `teleport` (a world map click): admins only; anyone else is ignored without a message.
pub(crate) fn teleport(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    (x, y, level): (i32, i32, i32),
    content: &mut dyn Content,
) -> Result<(), String> {
    if world.players[&id].rank < Rank::Admin {
        return Err("teleport needs admin".into());
    }
    if !(0..16384).contains(&x) || !(0..16384).contains(&y) || !(0..4).contains(&level) {
        return Err("teleport off the map".into());
    }
    move_player(world, ctx, id, (x, y, level), content);
    Ok(())
}

/// Moves a player now, interrupting what they were doing.
pub(crate) fn move_player(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    (x, y, level): (i32, i32, i32),
    content: &mut dyn Content,
) {
    content.on_interrupt(world, ctx, id);
    let p = world.players.get_mut(&id).expect("live player");
    p.pending_walk = None;
    p.walk_destination = None;
    p.actor.teleport(x, y, Some(level));
    p.snap = true;
    world.content.player(id).teleport_generation += 1;
}

// ---------------------------------------------------------------- friends chat

/// The private chat filter: everyone, friends only, or nobody sees the player online.
const PRIVATE_ON: u8 = 0;
const PRIVATE_FRIENDS: u8 = 1;
const PRIVATE_OFF: u8 = 2;
const UNRANKED: i64 = -1;
const FRIEND: i64 = 0;
const CORPORAL: i64 = 2;
const GENERAL: i64 = 6;
const OWNER: i64 = 7;
/// The setup interface's rank labels, from rank -1 (Anyone) to 7 (Only me).
const RANK_OPTIONS: [&str; 9] = [
    "Anyone",
    "Any friends",
    "Recruit+",
    "Corporal+",
    "Sergeant+",
    "Lieutenant+",
    "Captain+",
    "General+",
    "Only me",
];

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Friend {
    /// The account's save key; the list follows it through renames.
    key: String,
    /// Its display name when last seen.
    name: String,
    /// Friends chat rank, 0 (Friend) ..= 6 (General).
    rank: i64,
}

/// An ignored account: its key and its display name when last seen.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Ignored {
    key: String,
    name: String,
}

/// An account's friends, ignores and channel settings: `social` in its save. Kept for every
/// account loaded this run, so an offline owner's channel still has its ranks and settings.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Social {
    name: String,
    friends: Vec<Friend>,
    ignores: Vec<Ignored>,
    /// Friend requests to this account (mutual friends), oldest first.
    requests: Vec<Ignored>,
    /// The channel exists while it has a name.
    channel: Option<String>,
    entry_rank: i64,
    talk_rank: i64,
    kick_rank: i64,
    /// The owner key of the channel to rejoin at login.
    last_channel: Option<String>,
    /// The private chat filter (0 on, 1 friends, 2 off).
    private_filter: u8,
}

impl Social {
    fn new(name: &str) -> Self {
        Self {
            name: name.into(),
            friends: Vec::new(),
            ignores: Vec::new(),
            requests: Vec::new(),
            channel: None,
            entry_rank: UNRANKED,
            talk_rank: UNRANKED,
            kick_rank: CORPORAL,
            last_channel: None,
            private_filter: PRIVATE_ON,
        }
    }

    fn from_json(name: &str, v: &Value) -> Self {
        let mut s = Self::new(v["name"].as_str().unwrap_or(name));
        let rank = |k: &str, d: i64| v[k].as_i64().unwrap_or(d).clamp(UNRANKED, OWNER);
        s.friends = v["friends"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|f| {
                let name = f["name"].as_str()?.to_string();
                let rank = f["rank"].as_i64().unwrap_or(FRIEND).clamp(FRIEND, GENERAL);
                Some(Friend {
                    key: key_or_name(&f["key"], &name),
                    name,
                    rank,
                })
            })
            .collect();
        // Older saves list ignores as bare names.
        s.ignores = v["ignores"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|n| {
                let name = n.as_str().or_else(|| n["name"].as_str())?.to_string();
                Some(Ignored {
                    key: key_or_name(&n["key"], &name),
                    name,
                })
            })
            .collect();
        s.requests = v["requests"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|n| {
                let name = n["name"].as_str()?.to_string();
                Some(Ignored {
                    key: key_or_name(&n["key"], &name),
                    name,
                })
            })
            .collect();
        s.channel = v["channel"].as_str().map(str::to_string);
        s.entry_rank = rank("entryRank", UNRANKED);
        s.talk_rank = rank("talkRank", UNRANKED);
        s.kick_rank = rank("kickRank", CORPORAL);
        s.last_channel = v["lastChannel"].as_str().map(str::to_string);
        s.private_filter = v["privateFilter"]
            .as_u64()
            .map_or(PRIVATE_ON, |f| f.min(2) as u8);
        s
    }

    fn to_json(&self) -> Value {
        json!({
            "name": self.name,
            "friends": self.friends.iter().map(|f| json!({ "name": f.name, "key": f.key, "rank": f.rank })).collect::<Vec<_>>(),
            "ignores": self.ignores.iter().map(|i| json!({ "name": i.name, "key": i.key })).collect::<Vec<_>>(),
            "requests": self.requests.iter().map(|i| json!({ "name": i.name, "key": i.key })).collect::<Vec<_>>(),
            "channel": self.channel,
            "entryRank": self.entry_rank,
            "talkRank": self.talk_rank,
            "kickRank": self.kick_rank,
            "lastChannel": self.last_channel,
            "privateFilter": self.private_filter,
        })
    }

    fn friend(&self, key: &str) -> Option<&Friend> {
        self.friends.iter().find(|f| f.key == key)
    }

    fn ignores(&self, key: &str) -> bool {
        self.ignores.iter().any(|i| i.key == key)
    }

    fn ignores_name(&self, name: &str) -> bool {
        let n = account_key(name);
        self.ignores.iter().any(|i| account_key(&i.name) == n)
    }

    /// The key of the listed friend or ignore currently known as `name`.
    fn listed_key(&self, name: &str) -> Option<String> {
        let n = account_key(name);
        let friends = self.friends.iter().map(|f| (&f.key, &f.name));
        let ignores = self.ignores.iter().map(|i| (&i.key, &i.name));
        (friends.chain(ignores))
            .find(|(_, m)| account_key(m) == n)
            .map(|(k, _)| k.clone())
    }

    /// Account `key` is now called `name`.
    fn renamed(&mut self, key: &str, name: &str) {
        for f in self.friends.iter_mut().filter(|f| f.key == key) {
            f.name = name.into();
        }
        for i in (self.ignores.iter_mut())
            .chain(&mut self.requests)
            .filter(|i| i.key == key)
        {
            i.name = name.into();
        }
    }
}

/// A saved entry's key, or the name key for entries saved without one.
fn key_or_name(key: &Value, name: &str) -> String {
    key.as_str()
        .map_or_else(|| account_key(name), str::to_string)
}

/// Live channels by owner account key, and every loaded account's social lists.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct FriendsChats {
    channels: BTreeMap<String, FriendsChannelState>,
    /// Player id to the owner key of its channel.
    membership: BTreeMap<u32, String>,
    accounts: BTreeMap<String, Social>,
    /// Players whose next name dialog names their channel (the setup's Set prefix).
    naming: BTreeSet<u32>,
    /// Accounts found in the store or seen this run: lowercased display name -> save key.
    known: BTreeMap<String, String>,
    /// Offline accounts whose lists changed, for the pipeline to write to their saves.
    offline_saves: BTreeSet<String>,
}

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct FriendsChannelState {
    members: BTreeSet<u32>,
    /// Kicked account keys and the tick their ban ends.
    bans: BTreeMap<String, u64>,
}

/// Whether the account now called `name` is on `id`'s ignore list.
pub(crate) fn ignores(world: &World, id: u32, name: &str) -> bool {
    world.players.contains_key(&id)
        && (world.friends.accounts)
            .get(&key_of(world, id))
            .is_some_and(|s| s.ignores_name(name))
}

fn key_of(world: &World, id: u32) -> String {
    world.players[&id].account.clone()
}

/// The save key of the account named `name`: online, seen this run or loaded.
fn resolve(world: &World, name: &str) -> Option<String> {
    let n = account_key(name);
    if let Some(p) = world.player_by_name(name) {
        return Some(p.account.clone());
    }
    let fc = &world.friends;
    fc.known.get(&n).cloned().or_else(|| {
        (fc.accounts.iter())
            .find(|(_, s)| account_key(&s.name) == n)
            .map(|(k, _)| k.clone())
    })
}

fn social_mut(world: &mut World, id: u32) -> &mut Social {
    let (key, name) = (key_of(world, id), world.players[&id].name.clone());
    world.content.saves.insert(id);
    world
        .friends
        .accounts
        .entry(key)
        .or_insert_with(|| Social::new(&name))
}

/// The channel rank of account `key` in `owner`'s channel.
fn rank_of(world: &World, owner: &str, key: &str) -> i64 {
    if key == owner {
        return OWNER;
    }
    world
        .friends
        .accounts
        .get(owner)
        .and_then(|s| s.friend(key))
        .map_or(UNRANKED, |f| f.rank)
}

fn rank_in(world: &World, owner: &str, id: u32) -> i64 {
    world
        .players
        .get(&id)
        .map_or(UNRANKED, |p| rank_of(world, owner, &p.account))
}

/// Whether `id` sees account `key` online: it is in the world, does not ignore `id`, and its
/// private filter lets `id` see it (on, or friends with `id` on its friends list).
fn visible(world: &World, id: u32, key: &str) -> Option<String> {
    let other = world.player_by_account(key)?;
    let me = key_of(world, id);
    let s = world.friends.accounts.get(key);
    let shown = match s.map_or(PRIVATE_ON, |s| s.private_filter) {
        PRIVATE_ON => true,
        PRIVATE_FRIENDS => s.is_some_and(|s| s.friend(&me).is_some()),
        _ => false,
    };
    let ignored = s.is_some_and(|s| s.ignores(&me));
    (shown && !ignored).then(|| other.name.clone())
}

/// Online players with account `key` as a friend who see it online.
fn seen_by(world: &World, key: &str) -> BTreeSet<u32> {
    world
        .players
        .values()
        .filter(|p| p.account != key)
        .filter(|p| {
            let s = world.friends.accounts.get(&p.account);
            s.is_some_and(|s| s.friend(key).is_some()) && visible(world, p.id, key).is_some()
        })
        .map(|p| p.id)
        .collect()
}

/// "X has logged in." and "X has logged out." to the friends whose view of `key` changed.
fn announce(world: &mut World, key: &str, name: &str, before: &BTreeSet<u32>) {
    let after = seen_by(world, key);
    for &w in after.difference(before) {
        let chat_type = world.rules.ids.chat.login_logout;
        game(world, w, &format!("{name} has logged in."), Some(chat_type));
    }
    for &w in before.difference(&after) {
        let chat_type = world.rules.ids.chat.login_logout;
        game(
            world,
            w,
            &format!("{name} has logged out."),
            Some(chat_type),
        );
    }
}

fn snapshot(world: &mut World, id: u32) {
    let fc = &world.friends;
    let channel = fc.membership.get(&id).and_then(|owner| {
        let c = fc.channels.get(owner)?;
        let settings = fc.accounts.get(owner)?;
        let mut members: Vec<FriendsChatMember> = c
            .members
            .iter()
            .filter_map(|m| world.players.get(m))
            .map(|p| FriendsChatMember {
                name: p.name.clone(),
                world: world.rules.world(),
                rank: rank_in(world, owner, p.id),
            })
            .collect();
        members.sort_by_key(|m| m.name.to_lowercase());
        Some(FriendsChannel {
            name: settings.channel.clone()?,
            owner: settings.name.clone(),
            min_kick_rank: settings.kick_rank,
            local_rank: rank_in(world, owner, id),
            members,
        })
    });
    let me = fc.accounts.get(&key_of(world, id));
    let mut friends: Vec<FriendEntry> = me
        .map(|s| s.friends.as_slice())
        .unwrap_or_default()
        .iter()
        .map(|f| {
            let online = visible(world, id, &f.key);
            FriendEntry {
                name: online.clone().unwrap_or_else(|| f.name.clone()),
                previous_name: String::new(),
                world: if online.is_some() {
                    world.rules.world()
                } else {
                    0
                },
                rank: f.rank,
                is_online: online.is_some(),
            }
        })
        .collect();
    friends.sort_by_key(|f| f.name.to_lowercase());
    let mut ignores: Vec<IgnoreEntry> = me
        .map(|s| s.ignores.as_slice())
        .unwrap_or_default()
        .iter()
        .map(|i| IgnoreEntry {
            name: i.name.clone(),
            previous_name: String::new(),
        })
        .collect();
    ignores.sort_by_key(|i| i.name.to_lowercase());
    let msg = ServerMessage::FriendsChat {
        channel,
        friends,
        ignores,
    };
    world.content.out(id).misc.push(("friends_chat", msg));
}

fn broadcast(world: &mut World, owner: &str) {
    let members: Vec<u32> = world
        .friends
        .channels
        .get(owner)
        .map(|c| c.members.iter().copied().collect())
        .unwrap_or_default();
    for m in members {
        snapshot(world, m);
    }
}

/// Online players with account `key` on their friends list get a fresh list.
fn refresh_watchers(world: &mut World, key: &str) {
    let watchers: Vec<u32> = world
        .players
        .values()
        .filter(|p| {
            world
                .friends
                .accounts
                .get(&p.account)
                .is_some_and(|s| s.friend(key).is_some())
        })
        .map(|p| p.id)
        .collect();
    for w in watchers {
        snapshot(world, w);
    }
}

fn remove_member(world: &mut World, owner: &str, id: u32) {
    let fc = &mut world.friends;
    fc.membership.remove(&id);
    let Some(c) = fc.channels.get_mut(owner) else {
        return;
    };
    c.members.remove(&id);
    if c.members.is_empty() {
        fc.channels.remove(owner);
    } else {
        broadcast(world, owner);
    }
}

fn clean_name(raw: &str) -> Option<String> {
    kit_protocol::wire::account_name(raw).map(str::to_string)
}

/// The save key of the account named `name`: in the world, seen, in the store's directory,
/// or (an account without an id) a save under its name.
fn lookup(world: &World, store: &mut dyn Store, name: &str) -> Result<Option<String>, StoreError> {
    if let Some(key) = resolve(world, name) {
        return Ok(Some(key));
    }
    if let Some(key) = store.account_by_name(name)? {
        return Ok(Some(key));
    }
    let legacy = account_key(name);
    Ok((!legacy.is_empty() && store.load_player(&legacy)?.is_some()).then_some(legacy))
}

/// Notes the account named `name`, for a friend or ignore add or a channel join.
fn note_account(world: &mut World, store: &mut dyn Store, name: &str) -> Result<(), StoreError> {
    if resolve(world, name).is_none()
        && let Some(key) = lookup(world, store, name)?
    {
        world.friends.known.insert(account_key(name), key);
    }
    Ok(())
}

/// Loads an offline account's lists from its save, once, so its channel can be joined.
fn load_account(world: &mut World, store: &mut dyn Store, name: &str) -> Result<(), StoreError> {
    note_account(world, store, name)?;
    match resolve(world, name) {
        Some(key) => load_key(world, store, &key),
        None => Ok(()),
    }
}

fn load_key(world: &mut World, store: &mut dyn Store, key: &str) -> Result<(), StoreError> {
    if world.friends.accounts.contains_key(key) {
        return Ok(());
    }
    if let Some(save) = store.load_player(key)?
        && let Some(v) = save.get("social")
    {
        let name = save["name"].as_str().unwrap_or(key);
        let social = Social::from_json(name, v);
        (world.friends.known).insert(account_key(&social.name), key.to_string());
        world.friends.accounts.insert(key.to_string(), social);
    }
    Ok(())
}

/// Before an intent runs: the saves a join may read (the owner's ranks and settings), and the
/// account a friend or ignore add names.
pub(crate) fn prefetch(
    world: &mut World,
    store: &mut dyn Store,
    intent: &Intent,
) -> Result<(), StoreError> {
    match intent {
        // Mutual adds and removes change the other account's lists too.
        Intent::Friend {
            action: FriendAction::Add | FriendAction::Remove,
            name,
            ..
        } if world.rules.constants.social.mutual_friends => load_account(world, store, name),
        Intent::Friend {
            action: FriendAction::Add,
            name,
            ..
        }
        | Intent::Ignore {
            action: IgnoreAction::Add,
            name,
        } => note_account(world, store, name),
        Intent::FriendsChat {
            action: FriendsChatAction::Join,
            name: Some(name),
        }
        | Intent::Resume {
            value: ResumeValue::Name(name),
            ..
        } => load_account(world, store, name),
        Intent::PrivateMessage { to, .. } => note_account(world, store, to),
        _ => Ok(()),
    }
}

/// A player entered the world: its lists from the save, a snapshot, its friends told, and
/// the last channel rejoined. A reconnected orphan keeps its channel.
pub(crate) fn entered(
    world: &mut World,
    store: &mut dyn Store,
    id: u32,
    save: Option<&Value>,
    reconnect: bool,
) -> Result<(), StoreError> {
    let (key, name) = (key_of(world, id), world.players[&id].name.clone());
    if !reconnect {
        let mut social = save
            .and_then(|s| s.get("social"))
            .map_or_else(|| Social::new(&name), |v| Social::from_json(&name, v));
        social.name = name.clone();
        let last = social.last_channel.clone();
        world.friends.accounts.insert(key.clone(), social);
        world.friends.known.insert(account_key(&name), key.clone());
        // Lists that hold this account show its current name (it may have been renamed).
        for s in world.friends.accounts.values_mut() {
            s.renamed(&key, &name);
        }
        announce(world, &key, &name, &BTreeSet::new());
        let asked: Vec<String> = (world.friends.accounts[&key].requests.iter())
            .map(|r| format!("{} wants to be your friend.", r.name))
            .collect();
        for text in asked {
            game(world, id, &text, None);
        }
        if let Some(owner) = last {
            load_key(world, store, &owner)?;
            join_by_owner(world, world.tick, id, &owner, false);
        }
    }
    snapshot(world, id);
    refresh_watchers(world, &key);
    Ok(())
}

pub(crate) fn friends_action(
    world: &mut World,
    tick: u64,
    id: u32,
    action: FriendsChatAction,
    name: Option<&str>,
) -> Result<(), String> {
    match action {
        FriendsChatAction::Join => join(world, tick, id, name.unwrap_or_default()),
        FriendsChatAction::Leave => {
            let Some(owner) = world.friends.membership.get(&id).cloned() else {
                return Err("not in a chat-channel".into());
            };
            remove_member(world, &owner, id);
            social_mut(world, id).last_channel = None;
            snapshot(world, id);
            let text = "You have left the chat-channel.";
            let chat_type = world.rules.ids.chat.notification;
            game(world, id, text, Some(chat_type));
            Ok(())
        }
        FriendsChatAction::Kick => kick(world, tick, id, name.unwrap_or_default()),
    }
}

fn join(world: &mut World, tick: u64, id: u32, raw: &str) -> Result<(), String> {
    let owner = clean_name(raw).and_then(|n| resolve(world, &n));
    if owner.is_some_and(|o| join_by_owner(world, tick, id, &o, true)) {
        return Ok(());
    }
    Err("could not join the chat-channel".into())
}

/// `joinByOwnerKey`: false (with a message when `notify`) when the channel is missing or
/// refuses this player.
fn join_by_owner(world: &mut World, tick: u64, id: u32, owner: &str, notify: bool) -> bool {
    let tell = |world: &mut World, text: &str| {
        if notify {
            game(world, id, text, None);
        }
    };
    let Some(settings) = world.friends.accounts.get(owner) else {
        tell(world, "The chat-channel you tried to join does not exist.");
        return false;
    };
    let Some(name) = settings.channel.clone() else {
        tell(world, "The chat-channel you tried to join does not exist.");
        return false;
    };
    let key = key_of(world, id);
    if settings.ignores(&key) {
        tell(world, "You are not allowed to join this chat-channel.");
        return false;
    }
    let entry_rank = settings.entry_rank;
    if world
        .friends
        .channels
        .get(owner)
        .and_then(|c| c.bans.get(&key))
        .is_some_and(|&until| until > tick)
    {
        tell(world, "You are temporarily banned from this chat-channel.");
        return false;
    }
    let rank = rank_of(world, owner, &key);
    if rank < entry_rank {
        let text = "You do not have a high enough rank to join this chat-channel.";
        tell(world, text);
        return false;
    }
    let previous = world.friends.membership.get(&id).cloned();
    if previous.as_deref() == Some(owner) {
        snapshot(world, id);
        return true;
    }
    if let Some(prev) = previous {
        remove_member(world, &prev, id);
    }
    let members: Vec<u32> = world
        .friends
        .channels
        .get(owner)
        .map(|c| c.members.iter().copied().collect())
        .unwrap_or_default();
    if members.len() >= world.rules.constants.social.max_channel_members {
        // Make room by removing the lowest lower rank, as the TS service did.
        let Some(&evict) = members
            .iter()
            .filter(|&&m| rank_in(world, owner, m) < rank)
            .min_by_key(|&&m| rank_in(world, owner, m))
        else {
            tell(world, "This chat-channel is currently full.");
            return false;
        };
        let text = "You have been removed to make room for a higher-ranked player.";
        game(world, evict, text, None);
        remove_member(world, owner, evict);
        snapshot(world, evict);
    }
    let c = world.friends.channels.entry(owner.into()).or_default();
    c.members.insert(id);
    world.friends.membership.insert(id, owner.into());
    social_mut(world, id).last_channel = Some(owner.into());
    let now = format!("Now talking in chat-channel {name}");
    let chat_type = world.rules.ids.chat.notification;
    game(world, id, &now, Some(chat_type));
    let hint = "To talk, start each line of chat with the / symbol.";
    let chat_type = world.rules.ids.chat.notification;
    game(world, id, hint, Some(chat_type));
    broadcast(world, owner);
    true
}

fn kick(world: &mut World, tick: u64, id: u32, raw: &str) -> Result<(), String> {
    let Some(owner) = world.friends.membership.get(&id).cloned() else {
        return Err("not in a chat-channel".into());
    };
    let kicker = rank_in(world, &owner, id);
    let kick_rank = world
        .friends
        .accounts
        .get(&owner)
        .map_or(CORPORAL, |s| s.kick_rank);
    if kicker < kick_rank.max(CORPORAL) {
        let text = "You are not a high enough rank to kick from this chat-channel.";
        return refuse(world, id, text, "rank too low to kick");
    }
    let named = account_key(raw);
    let target = world.friends.channels[&owner]
        .members
        .iter()
        .copied()
        .find(|m| {
            world
                .players
                .get(m)
                .is_some_and(|p| account_key(&p.name) == named)
        });
    let Some(target) = target else {
        return Err("no such member".into());
    };
    let key = key_of(world, target);
    if target == id || rank_in(world, &owner, target) >= kicker {
        let text = "You can only kick chat-channel members with a lower rank.";
        return refuse(world, id, text, "can only kick a lower rank");
    }
    let kick_ban = world.rules.constants.social.kick_ban_ticks;
    if let Some(c) = world.friends.channels.get_mut(&owner) {
        c.bans.insert(key, tick + kick_ban);
    }
    remove_member(world, &owner, target);
    social_mut(world, target).last_channel = None;
    snapshot(world, target);
    let text = "You have been kicked from the chat-channel.";
    let chat_type = world.rules.ids.chat.notification;
    game(world, target, text, Some(chat_type));
    Ok(())
}

/// Members below the channel's entry rank are kicked (no ban), as OSRS does when the owner
/// raises the rank or lowers a friend's.
fn enforce_entry_rank(world: &mut World, owner: &str) {
    let entry = world
        .friends
        .accounts
        .get(owner)
        .map_or(UNRANKED, |s| s.entry_rank);
    let below: Vec<u32> = world
        .friends
        .channels
        .get(owner)
        .map(|c| c.members.iter().copied().collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|&m| rank_in(world, owner, m) < entry)
        .collect();
    for m in below {
        remove_member(world, owner, m);
        social_mut(world, m).last_channel = None;
        snapshot(world, m);
        let text = "You have been kicked from the chat-channel.";
        let chat_type = world.rules.ids.chat.notification;
        game(world, m, text, Some(chat_type));
    }
}

fn friends_message(world: &mut World, id: u32, text: &str, player_type: i64) -> Result<(), String> {
    let Some(owner) = world.friends.membership.get(&id).cloned() else {
        let text = "You are not currently in a chat-channel.";
        return refuse(world, id, text, "not in a chat-channel");
    };
    let Some(settings) = world.friends.accounts.get(&owner) else {
        return Err("no chat-channel settings".into());
    };
    let (talk_rank, prefix) = (settings.talk_rank, settings.channel.clone());
    if rank_in(world, &owner, id) < talk_rank {
        let text = "You are not a high enough rank to talk in this chat-channel.";
        return refuse(world, id, text, "rank too low to talk");
    }
    let speaker = key_of(world, id);
    let msg = ServerMessage::Chat {
        message_type: "game".into(),
        text: text
            .chars()
            .take(world.rules.constants.social.max_message_chars)
            .collect(),
        from: Some(world.players[&id].name.clone()),
        prefix,
        player_id: Some(i64::from(id)),
        chat_type: Some(world.rules.ids.chat.message),
        player_type: Some(player_type),
    };
    for m in world.friends.channels[&owner].members.clone() {
        let ignored = world
            .friends
            .accounts
            .get(&key_of(world, m))
            .is_some_and(|s| s.ignores(&speaker));
        if !ignored {
            world.content.out(m).chat.push(msg.clone());
        }
    }
    Ok(())
}

/// A player leaving the world leaves its channel.
pub(crate) fn left_world(world: &mut World, id: u32) {
    world.friends.naming.remove(&id);
    if let Some(owner) = world.friends.membership.get(&id).cloned() {
        remove_member(world, &owner, id);
    }
}

/// Before a player leaves the world: the friends who see it online.
pub(crate) fn leaving(world: &World, id: u32) -> BTreeSet<u32> {
    seen_by(world, &key_of(world, id))
}

/// After a player left the world: its friends see it offline and are told.
pub(crate) fn gone(world: &mut World, key: &str, name: &str, seen: &BTreeSet<u32>) {
    refresh_watchers(world, key);
    announce(world, key, name, seen);
}

/// Renames an offline account through its save and the store's directory.
pub(crate) fn rename_offline(
    world: &mut World,
    store: &mut dyn Store,
    target: &str,
    raw: &str,
) -> Result<(), String> {
    let name = clean_name(raw).ok_or("not a valid name")?;
    let err = |e: StoreError| e.to_string();
    let key = (store.account_by_name(target).map_err(err)?)
        .filter(|k| k.starts_with('#'))
        .ok_or_else(|| format!("no account with an id named {target}"))?;
    if lookup(world, store, &name)
        .map_err(err)?
        .is_some_and(|k| k != key)
    {
        return Err(format!("{name} is taken"));
    }
    let mut save = (store.load_player(&key).map_err(err)?).unwrap_or_else(|| json!({}));
    save["name"] = json!(name);
    if let Some(s) = save["social"].as_object_mut() {
        s.insert("name".into(), json!(name));
    }
    store.save_player(&key, &save).map_err(err)?;
    store.rename_account(&key, &name).map_err(err)?;
    let fc = &mut world.friends;
    fc.known.remove(&account_key(target));
    fc.known.insert(account_key(&name), key.clone());
    if let Some(s) = fc.accounts.get_mut(&key) {
        s.name = name.clone();
    }
    for s in fc.accounts.values_mut() {
        s.renamed(&key, &name);
    }
    refresh_watchers(world, &key);
    Ok(())
}

/// Renames the player in the world: the save key stays, every loaded list that holds the
/// account shows the new name, and friends who see it get fresh lists.
pub(crate) fn rename(
    world: &mut World,
    store: &mut dyn Store,
    id: u32,
    raw: &str,
) -> Result<String, String> {
    let name = clean_name(raw).ok_or("not a valid name")?;
    let key = key_of(world, id);
    if !key.starts_with('#') {
        return Err("the account has no id to keep through a rename".into());
    }
    let taken = lookup(world, store, &name).map_err(|e| e.to_string())?;
    if taken.is_some_and(|k| k != key) {
        return Err(format!("{name} is taken"));
    }
    let p = world.players.get_mut(&id).ok_or("no such player")?;
    let old = std::mem::replace(&mut p.name, name.clone());
    p.appearance_changed = true;
    let fc = &mut world.friends;
    fc.known.remove(&account_key(&old));
    fc.known.insert(account_key(&name), key.clone());
    if let Some(s) = fc.accounts.get_mut(&key) {
        s.name = name.clone();
    }
    for s in fc.accounts.values_mut() {
        s.renamed(&key, &name);
    }
    store
        .rename_account(&key, &name)
        .map_err(|e| e.to_string())?;
    world.content.saves.insert(id);
    snapshot(world, id);
    refresh_watchers(world, &key);
    Ok(old)
}

// ---------------------------------------------------------------- channel setup

/// Ops on the channel tab's Setup button (7:20) and the setup interface (94), or `None` for
/// any other component.
pub(crate) fn setup_ui(
    world: &mut World,
    id: u32,
    widget: i64,
    op: u8,
) -> Option<Result<(), String>> {
    let (group, component, op) = (widget >> 16, widget & 0xffff, i64::from(op));
    let g = world.rules.ids.groups;
    if (group, component, op) == (g.friends_chat_tab, 20, 1) {
        open_setup(world, id);
        return Some(Ok(()));
    }
    let setup = g.friends_chat_setup;
    if group != setup || !world.content.is_open(id, setup) {
        return None;
    }
    // Option `op` is RANK_OPTIONS[op - 1], rank op - 2.
    let rank = op - 2;
    match (component, op) {
        (10, 1) => {
            world.friends.naming.insert(id);
            let text = "Enter a name for your chat-channel:";
            let script = world.rules.ids.scripts.name_prompt;
            let run = json!({ "action": "run_script", "scriptId": script, "args": [text] });
            world.content.widget(id, run);
        }
        (10, 2) => disable(world, id),
        (13 | 16, 1..=9) | (19, 4..=9) => {
            let s = social_mut(world, id);
            match component {
                13 => s.entry_rank = rank,
                16 => s.talk_rank = rank,
                _ => s.kick_rank = rank,
            }
            setup_text(world, id);
            let owner = key_of(world, id);
            enforce_entry_rank(world, &owner);
            broadcast(world, &owner);
        }
        _ => return None,
    }
    Some(Ok(()))
}

fn open_setup(world: &mut World, id: u32) {
    let o = crate::host::OpenOptions::default();
    let setup = world.rules.ids.groups.friends_chat_setup;
    world.content.open_modal(id, setup, Value::Null, o);
    setup_text(world, id);
}

fn rank_label(rank: i64) -> &'static str {
    RANK_OPTIONS[(rank.clamp(UNRANKED, OWNER) + 1) as usize]
}

fn setup_text(world: &mut World, id: u32) {
    let s = world.friends.accounts.get(&key_of(world, id));
    let name = s.and_then(|s| s.channel.clone());
    let texts = [
        (10, name.unwrap_or_else(|| "Not set".into())),
        (13, rank_label(s.map_or(UNRANKED, |s| s.entry_rank)).into()),
        (16, rank_label(s.map_or(UNRANKED, |s| s.talk_rank)).into()),
        (19, rank_label(s.map_or(CORPORAL, |s| s.kick_rank)).into()),
    ];
    let setup = world.rules.ids.groups.friends_chat_setup;
    for (component, text) in texts {
        let uid = (setup << 16) | component;
        world.content.widget(
            id,
            json!({ "action": "set_text", "uid": uid, "text": text }),
        );
    }
}

/// Whether a name dialog answer names this player's channel (the setup's Set prefix).
pub(crate) fn naming(world: &World, id: u32) -> bool {
    world.friends.naming.contains(&id)
}

/// The Set prefix name dialog's answer.
pub(crate) fn set_channel_name(
    world: &mut World,
    tick: u64,
    id: u32,
    raw: &str,
) -> Result<(), String> {
    world.friends.naming.remove(&id);
    let Some(name) = clean_name(raw) else {
        let text = "Chat-channel names must contain 1 to 12 valid characters.";
        return refuse(world, id, text, "bad chat-channel name");
    };
    social_mut(world, id).channel = Some(name.clone());
    game(
        world,
        id,
        &format!("Your chat-channel is now named {name}."),
        None,
    );
    setup_text(world, id);
    let key = key_of(world, id);
    broadcast(world, &key);
    join_by_owner(world, tick, id, &key, true);
    Ok(())
}

/// The setup's Disable: the channel loses its name and everyone in it is removed.
fn disable(world: &mut World, id: u32) {
    let key = key_of(world, id);
    social_mut(world, id).channel = None;
    if let Some(c) = world.friends.channels.remove(&key) {
        for m in c.members {
            world.friends.membership.remove(&m);
            if world.players.contains_key(&m) {
                social_mut(world, m).last_channel = None;
                snapshot(world, m);
                let text = "This chat-channel has been disabled.";
                let chat_type = world.rules.ids.chat.notification;
                game(world, m, text, Some(chat_type));
            }
        }
    }
    setup_text(world, id);
}

// ---------------------------------------------------------------- friends and ignores

pub(crate) fn friend(
    world: &mut World,
    id: u32,
    action: FriendAction,
    raw: &str,
    rank: Option<i64>,
) -> Result<(), String> {
    let me = key_of(world, id);
    let Some(name) = clean_name(raw) else {
        return Err("bad name".into());
    };
    let s = world.friends.accounts.get(&me);
    let found = resolve(world, &name).or_else(|| s.and_then(|s| s.listed_key(&name)));
    let key = found.clone().unwrap_or_default();
    let caps = world.rules.constants.social;
    let listed = s.is_some_and(|s| s.friend(&key).is_some());
    match action {
        FriendAction::Add => {
            let refusal = if key == me {
                Some("You can't add yourself to your own friend list.".to_string())
            } else if found.is_none() {
                Some("Unable to add friend - unknown player.".into())
            } else if listed {
                Some(format!("{name} is already on your friend list."))
            } else if s.is_some_and(|s| s.friends.len() >= caps.max_friends) {
                Some("Your friend list is full.".into())
            } else if s.is_some_and(|s| s.ignores(&key)) {
                Some(format!("Please remove {name} from your ignore list first."))
            } else {
                None
            };
            if let Some(text) = refusal {
                return refuse(world, id, &text, "friend not added");
            }
            if caps.mutual_friends {
                mutual_add(world, id, &key, name)?;
            } else {
                social_mut(world, id).friends.push(Friend {
                    key,
                    name,
                    rank: FRIEND,
                });
            }
        }
        // Removing someone who asked declines the request.
        FriendAction::Remove
            if !listed && s.is_some_and(|s| s.requests.iter().any(|r| r.key == key)) =>
        {
            social_mut(world, id).requests.retain(|r| r.key != key);
        }
        FriendAction::Remove | FriendAction::Rank if !listed => {
            return Err(format!("{name} is not a friend"));
        }
        FriendAction::Remove => {
            social_mut(world, id).friends.retain(|f| f.key != key);
            if caps.mutual_friends
                && let Some(theirs) = world.friends.accounts.get_mut(&key)
            {
                theirs.friends.retain(|f| f.key != me);
                lists_changed(world, &key);
            }
        }
        FriendAction::Rank => {
            let rank = rank.unwrap_or(FRIEND).clamp(FRIEND, GENERAL);
            if let Some(f) = social_mut(world, id)
                .friends
                .iter_mut()
                .find(|f| f.key == key)
            {
                f.rank = rank;
            }
        }
    }
    snapshot(world, id);
    enforce_entry_rank(world, &me);
    broadcast(world, &me);
    Ok(())
}

/// A mutual add: accepts `key`'s request to this player, else asks `key`. Needs their lists
/// loaded (`prefetch`).
fn mutual_add(world: &mut World, id: u32, key: &str, name: String) -> Result<(), String> {
    let (me, my_name) = (key_of(world, id), world.players[&id].name.clone());
    let max = world.rules.constants.social.max_friends;
    let asked =
        (world.friends.accounts.get(&me)).is_some_and(|s| s.requests.iter().any(|r| r.key == key));
    let Some(theirs) = world.friends.accounts.get_mut(key) else {
        return refuse(
            world,
            id,
            "Unable to add friend - unknown player.",
            "friend not added",
        );
    };
    if asked {
        if theirs.friends.len() >= max {
            let text = format!("{name}'s friend list is full.");
            return refuse(world, id, &text, "friend not added");
        }
        theirs.friends.retain(|f| f.key != me);
        theirs.friends.push(Friend {
            key: me.clone(),
            name: my_name.clone(),
            rank: FRIEND,
        });
        let mine = social_mut(world, id);
        mine.requests.retain(|r| r.key != key);
        mine.friends.push(Friend {
            key: key.into(),
            name,
            rank: FRIEND,
        });
        tell(world, key, &format!("{my_name} is now your friend."));
    } else if theirs.requests.iter().any(|r| r.key == me) {
        let text = format!("You have already asked {name} to be your friend.");
        return refuse(world, id, &text, "friend not added");
    } else {
        // An ignoring account gets no request; the sender is not told.
        if !theirs.ignores(&me) {
            theirs.requests.push(Ignored {
                key: me,
                name: my_name.clone(),
            });
            tell(world, key, &format!("{my_name} wants to be your friend."));
        }
        game(world, id, &format!("Friend request sent to {name}."), None);
    }
    lists_changed(world, key);
    Ok(())
}

/// Account `key`'s lists changed: an online player is saved and sent them, an offline one's
/// save is rewritten after the tick.
fn lists_changed(world: &mut World, key: &str) {
    match world.player_by_account(key).map(|p| p.id) {
        Some(id) => {
            world.content.saves.insert(id);
            snapshot(world, id);
        }
        None => {
            world.friends.offline_saves.insert(key.into());
        }
    }
}

/// A game message to account `key` if it is online.
fn tell(world: &mut World, key: &str, text: &str) {
    if let Some(id) = world.player_by_account(key).map(|p| p.id) {
        game(world, id, text, None);
    }
}

/// Writes the lists of offline accounts that changed into their saves.
pub(crate) fn save_offline(world: &mut World, store: &mut dyn Store) -> Result<(), StoreError> {
    for key in std::mem::take(&mut world.friends.offline_saves) {
        let Some(s) = world.friends.accounts.get(&key) else {
            continue;
        };
        if world.player_by_account(&key).is_some() {
            continue;
        }
        if let Some(mut save) = store.load_player(&key)? {
            save["social"] = s.to_json();
            store.save_player(&key, &save)?;
        }
    }
    Ok(())
}

pub(crate) fn ignore(
    world: &mut World,
    id: u32,
    action: IgnoreAction,
    raw: &str,
) -> Result<(), String> {
    let me = key_of(world, id);
    let Some(name) = clean_name(raw) else {
        return Err("bad name".into());
    };
    let s = world.friends.accounts.get(&me);
    let found = resolve(world, &name).or_else(|| s.and_then(|s| s.listed_key(&name)));
    let key = found.clone().unwrap_or_default();
    let caps = world.rules.constants.social;
    let listed = s.is_some_and(|s| s.ignores(&key));
    match action {
        IgnoreAction::Add => {
            let refusal = if key == me {
                Some("You can't add yourself to your own ignore list.".to_string())
            } else if found.is_none() {
                Some("Unable to add name - unknown player.".into())
            } else if listed {
                Some(format!("{name} is already on your ignore list."))
            } else if s.is_some_and(|s| s.ignores.len() >= caps.max_ignores) {
                Some("Your ignore list is full.".into())
            } else if s.is_some_and(|s| s.friend(&key).is_some()) {
                Some(format!("Please remove {name} from your friend list first."))
            } else {
                None
            };
            if let Some(text) = refusal {
                // The list goes out again so a client that showed the add early takes it back.
                snapshot(world, id);
                return refuse(world, id, &text, "ignore not added");
            }
            social_mut(world, id).ignores.push(Ignored {
                key: key.clone(),
                name,
            });
            // An ignored member leaves the owner's channel.
            let member = world
                .friends
                .channels
                .get(&me)
                .and_then(|c| c.members.iter().copied().find(|&m| key_of(world, m) == key));
            if let Some(m) = member {
                remove_member(world, &me, m);
                snapshot(world, m);
            }
        }
        IgnoreAction::Remove if !listed => return Err(format!("{name} is not ignored")),
        IgnoreAction::Remove => {
            social_mut(world, id).ignores.retain(|i| i.key != key);
        }
    }
    snapshot(world, id);
    // Whoever has this player as a friend may now see it online or offline.
    refresh_watchers(world, &me);
    Ok(())
}

/// `private_message`: to an online player who does not ignore the sender. Both sides get the
/// line (chat types 3 and 6), the recipient with the sender's crown.
pub(crate) fn private_message(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    to: &str,
    text: &str,
    content: &mut dyn Content,
) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("empty chat".into());
    }
    // Sending with private chat off sets it to friends (OSRS; the client mirrors it).
    let filter = world.friends.accounts.get(&key_of(world, id));
    if filter.is_some_and(|s| s.private_filter == PRIVATE_OFF) {
        chat_filter(world, id, PRIVATE_FRIENDS)?;
    }
    let target = resolve(world, to)
        .filter(|key| visible(world, id, key).is_some())
        .and_then(|key| world.player_by_account(&key))
        .map(|p| p.id)
        .filter(|&t| t != id);
    let Some(target) = target else {
        let text = "Unable to send message - player unavailable.";
        return refuse(world, id, text, "player unavailable");
    };
    let (text, player_type) = checked(world, ctx, id, text, content)?;
    let text = text.as_str();
    let line = |from: &str, chat_type: i64, player_type: Option<i64>| ServerMessage::Chat {
        message_type: "game".into(),
        text: text.into(),
        from: Some(from.into()),
        prefix: None,
        player_id: None,
        chat_type: Some(chat_type),
        player_type,
    };
    let (me, them) = (
        world.players[&id].name.clone(),
        world.players[&target].name.clone(),
    );
    let chat = world.rules.ids.chat;
    let received = line(&me, chat.private_from, Some(player_type));
    world.content.out(target).chat.push(received);
    world
        .content
        .out(id)
        .chat
        .push(line(&them, chat.private_to, None));
    Ok(())
}

/// `chat_filter`: the private filter decides who sees the player online and who can message
/// it; friends see the change as a login or logout.
pub(crate) fn chat_filter(world: &mut World, id: u32, private: u8) -> Result<(), String> {
    if private > 2 {
        return Err("bad private filter".into());
    }
    let key = key_of(world, id);
    let before = seen_by(world, &key);
    social_mut(world, id).private_filter = private;
    refresh_watchers(world, &key);
    let name = world.players[&id].name.clone();
    announce(world, &key, &name, &before);
    Ok(())
}

/// The account's lists for its save.
pub(crate) fn save_json(world: &World, key: &str) -> Option<Value> {
    world.friends.accounts.get(key).map(Social::to_json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_ignore_is_found_by_the_name_the_account_has_now() {
        let mut s = Social::new("alice");
        s.ignores.push(Ignored {
            key: "#7".into(),
            name: "Carol".into(),
        });
        assert!(s.ignores_name("carol"));
        assert!(!s.ignores_name("bob"));
        s.renamed("#7", "Caz");
        assert!(s.ignores_name("caz") && !s.ignores_name("carol"));
    }

    #[test]
    fn entries_round_trip_and_old_ones_are_players() {
        let entry = |rank, account, name: &str, frame| Entry {
            rank,
            guest: false,
            account,
            name: name.into(),
            frame,
        };
        let rec = entry_record("Alice", Rank::Admin, false, Some(7), &[1, 2]);
        assert_eq!(
            parse_entry(&rec),
            Some(entry(Rank::Admin, Some(7), "Alice", &[1u8, 2][..]))
        );
        let guest = entry_record("Gus", Rank::Player, true, Some(8), &[3]);
        assert_eq!(
            parse_entry(&guest),
            Some(Entry {
                guest: true,
                ..entry(Rank::Player, Some(8), "Gus", &[3u8][..])
            })
        );
        let v2 = entry_record("Alice", Rank::Admin, false, None, &[1, 2]);
        assert_eq!(
            parse_entry(&v2),
            Some(entry(Rank::Admin, None, "Alice", &[1u8, 2][..]))
        );
        let old = [3, b'b', b'o', b'b', 9];
        assert_eq!(
            parse_entry(&old),
            Some(entry(Rank::Player, None, "bob", &[9u8][..]))
        );
        assert_eq!(Rank::parse(" Admin "), Some(Rank::Admin));
        assert!(Rank::Developer > Rank::Admin && Rank::Admin > Rank::Moderator);
    }
}
