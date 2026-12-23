// web/wasm_main.cpp — browser (wasm) entry point for the single-player sandbox.
//
// Reactor-model module: JS calls _initialize() once, then openbw_init() after
// the MPQ bytes are available, then openbw_step() (timer) + openbw_render()
// (animation frame). File
// bytes come from JS through the js_read_data / js_file_size imports (the same
// pattern the old Emscripten build used); rendering goes to the framebuffer in
// web/wasm_backend.cpp, which JS blits to a <canvas>.

#include "sandbox.h"
#include "wasm_asset_reader.h"

#include <cstdio>
#include <cstdlib>
#include <cctype>

using namespace bwgame;

// --- logging sinks required by ui/common.h ------------------------------
namespace bwgame {
namespace ui {
void log_str(a_string str) { fwrite(str.data(), str.size(), 1, stdout); fflush(stdout); }
void fatal_error_str(a_string str) { fprintf(stderr, "openbw fatal: %s\n", str.c_str()); abort(); }
}
}

// --- game globals -------------------------------------------------------
namespace {
using loader_t = data_loading::data_files_loader<data_loading::mpq_file<data_loading::js_file_reader<>>>;
loader_t* g_loader = nullptr;
play_ui* g_ui = nullptr;
}

#define OPENBW_EXPORT(name) __attribute__((export_name(#name))) extern "C"

// Build the game with `n` occupied slots. Every peer must pass an identical slot list (and
// the same map) or their initial states differ and lockstep is broken from frame 0.
static void init_game(int width, int height, int my_slot, const mp_slot* slots, size_t n, bool mission = false, bool campaign_start_units = false) {
	if (g_ui || my_slot < 0 || my_slot >= 8) error("invalid or already initialized game session");
	g_loader = new loader_t(data_loading::data_files_directory<loader_t>(""));
	if (mission) g_loader->mpqs.emplace_front("openbw.mission");

	race_t my_race = race_t::terran;
	for (size_t k = 0; k != n; ++k) if (slots[k].slot == my_slot) my_race = slots[k].race;

	game_player player(*g_loader);
	g_ui = new play_ui(std::move(player), my_slot, my_race);
	g_ui->exit_on_close = false;
	g_ui->competitive = n > 1;   // victory/defeat only matters with an opponent
	g_ui->mission_mode = mission;
	g_ui->mission_started = !mission;
	g_ui->load_data_file = [](a_vector<uint8_t>& data, a_string filename) {
		(*g_loader)(data, std::move(filename));
	};
	g_ui->init();

	uint32_t rep_seed0 = 0;   // filled in at the map's setup point (see setup_melee_slots)
	data_loading::mpq_file<data_loading::js_file_reader<>> map_loader("openbw.map");
	// Tee the map's CHK out of the loader: a .rep embeds it verbatim, and it's the only
	// part of the replay we can't reconstruct from the sim afterwards.
	auto load_map = [&](a_vector<uint8_t>& out, a_string fn) {
		map_loader(out, fn);
		a_string low;
		for (char c : fn) low += (char)std::tolower((unsigned char)c);
		if (low.find("scenario.chk") != a_string::npos) g_ui->rep_map = out;
	};
	if (mission) {
		state& st = g_ui->player.st();
		game_load_functions game_load(st);
		game_load.load_map(load_map, [&]() {
			game_load.setup_info.victory_condition = 0;
			game_load.setup_info.tournament_mode = 0;
			game_load.setup_info.starting_units = 0;
			game_load.setup_info.resource_type = 0;
			game_load.setup_info.starting_minerals = 0;
			st.strict_triggers = true;
			if (st.players[my_slot].controller != player_t::controller_open || st.players[my_slot].race != my_race) error("mission human slot/race mismatch");
			for (size_t owner = 0; owner != 12; ++owner) {
				game_load.setup_info.create_melee_units_for_player[owner] = campaign_start_units && int(owner) == my_slot;
				if (st.players[owner].controller == player_t::controller_open) st.players[owner].controller = int(owner) == my_slot ? player_t::controller_occupied : player_t::controller_inactive;
				if (st.players[owner].controller == player_t::controller_computer) st.players[owner].controller = player_t::controller_computer_game;
			}
		});
		for (size_t record = 0; record != g_ui->game_st.triggers.size(); ++record) {
			const auto& trigger = g_ui->game_st.triggers[record];
			for (const auto& condition : trigger.conditions) {
				if (!condition.type) break;
				if (!(condition.flags & 2) && !state_functions::campaign_condition_supported(condition.type)) error("unsupported mission condition %d in trigger %zu", condition.type, record);
			}
			for (size_t index = 0; index != trigger.actions.size(); ++index) {
				const auto& action = trigger.actions[index];
				if (!action.type) break;
				if (!(action.flags & 2) && !state_functions::campaign_action_supported(action.type)) error("unsupported mission action %d in trigger %zu action %zu", action.type, record, index);
			}
		}
	} else setup_melee_slots(g_ui->player.st(), load_map, slots, n, &rep_seed0);

	g_ui->wnd.create("OpenBW Web", 0, 0, width, height);
	g_ui->resize(width, height);
	g_ui->set_image_data();
	xy start = g_ui->game_st.start_locations[my_slot];
	g_ui->screen_pos = start - xy(width / 2, height / 2);

	// Seed the replay header from the loaded game. Everything here is fixed at start, so
	// the recording only has to accumulate actions from now on.
	if (!mission) {
		state& st = g_ui->player.st();
		replay_saver_state& r = g_ui->rep;
		r.map_data = g_ui->rep_map.data();
		r.map_data_size = g_ui->rep_map.size();
		r.map_tile_width = g_ui->game_st.map_tile_width;
		r.map_tile_height = g_ui->game_st.map_tile_height;
		r.tileset = (int)g_ui->game_st.tileset_index;
		r.active_player_count = (int)n;
		r.slot_count = (int)n;
		r.game_speed = 6;                 // "fastest", matching our default step rate
		r.game_type = 2;                  // melee
		r.random_seed = rep_seed0;
		r.game_name = "OpenBW Web";
		r.map_name = g_ui->game_st.scenario_name;
		r.player_name = "Player";
		// Must mirror setup_melee_slots, or a replayer rebuilds a different game.
		r.setup_info.victory_condition = 1;
		r.setup_info.tournament_mode = 0;
		r.setup_info.starting_units = 0;
		r.setup_info.resource_type = 1;
		r.setup_info.starting_minerals = 50;
		for (size_t i = 0; i != 12; ++i) {
			r.players[i] = st.players[i];
			r.setup_info.create_melee_units_for_player[i] = st.players[i].controller == player_t::controller_occupied;
		}
		for (size_t k = 0; k != n; ++k)
			r.player_names[slots[k].slot] = (int)k == my_slot ? "You" : "Opponent";
		g_ui->rep_on = g_ui->rep_map.size() != 0;
	}

	ui::log("openbw_init: map '%s' %dx%d, slot %d of %d, units=%d, fog_player=%d\n",
		g_ui->game_st.scenario_name, (int)g_ui->game_st.map_width,
		(int)g_ui->game_st.map_height, my_slot, (int)n,
		count_units(g_ui->player.st(), my_slot), g_ui->fog_player);
}

// Single-player. Call after all four archives' bytes are available in JS.
OPENBW_EXPORT(openbw_init) void openbw_init(int width, int height, int race, int slot) {
	mp_slot s{slot, (race_t)race};
	init_game(width, height, slot, &s, 1);
}

OPENBW_EXPORT(openbw_init_campaign) void openbw_init_campaign(int width, int height, int race, int slot, int create_starting_units) {
	if (create_starting_units != 0 && create_starting_units != 1) error("invalid mission starting-unit setting");
	mp_slot human{slot, (race_t)race};
	init_game(width, height, slot, &human, 1, true, create_starting_units != 0);
}

// Resize the render target (e.g. when the browser window changes). Recreates
// the framebuffer at the new size; ui.resize() rebuilds the surfaces.
OPENBW_EXPORT(openbw_resize) void openbw_resize(int width, int height) {
	if (!g_ui) return;
	g_ui->wnd.destroy();
	g_ui->wnd.create("OpenBW Web", 0, 0, width, height);
	g_ui->resize(width, height);
}

// Nudge the camera by (dx, dy) map pixels (e.g. from a trackpad/wheel scroll).
// ui.update() clamps screen_pos to the map each frame.
OPENBW_EXPORT(openbw_pan) void openbw_pan(int dx, int dy) {
	if (g_ui) g_ui->screen_pos += xy(dx, dy);
}
OPENBW_EXPORT(openbw_camera) int openbw_camera(int axis) {
	if (axis < 0 || axis > 1) error("invalid camera axis");
	return g_ui ? (axis ? g_ui->screen_pos.y : g_ui->screen_pos.x) : 0;
}
OPENBW_EXPORT(openbw_view_settings) void openbw_view_settings(int speed, int bars) {
	if (!g_ui || speed < 0 || speed > 48 || bars < 0 || bars > 2) error("Invalid view preferences");
	g_ui->edge_speed = speed;
	g_ui->friendly_bars = bars;
}
OPENBW_EXPORT(openbw_idle_workers) int openbw_idle_workers(int select) {
	return g_ui ? g_ui->idle_workers(select != 0) : 0;
}
OPENBW_EXPORT(openbw_select_wire) void openbw_select_wire(int id, int remove, int same_type) {
	if (g_ui) g_ui->select_wire(id, remove != 0, same_type != 0);
}
OPENBW_EXPORT(openbw_group_info) int openbw_group_info(int group) {
	if (!g_ui || group < 0 || group >= 10) return 0;
	int count = 0, hp = 0, max_hp = 0;
	for (auto id : g_ui->groups[group]) {
		auto* u = g_ui->get_unit(id);
		if (!u || u->owner != g_ui->my_player || g_ui->unit_dying(u)) continue;
		++count;
		hp += u->hp.ceil().integer_part();
		max_hp += u->unit_type->hitpoints.ceil().integer_part();
	}
	return count | (std::min(100, hp * 100 / std::max(1, max_hp)) << 8);
}
OPENBW_EXPORT(openbw_portrait_speaker) int openbw_portrait_speaker() {
	return g_ui ? g_ui->portrait_speaker : -1;
}
OPENBW_EXPORT(openbw_portrait_unit) int openbw_portrait_unit() {
	auto* unit = g_ui ? g_ui->primary_selected() : nullptr;
	return unit ? (int)g_ui->get_unit_id(unit).raw_value : -1;
}
OPENBW_EXPORT(openbw_player_race) int openbw_player_race() {
	return g_ui ? (int)g_ui->st.players[g_ui->my_player].race : 1;
}

// One simulation frame. JS drives this from a fixed-interval timer, so it keeps
// ticking (throttled) while the tab is backgrounded and never fast-forwards a
// backlog on return — unlike advancing by elapsed wall-clock time.
OPENBW_EXPORT(openbw_step) void openbw_step() {
	if (g_ui && !(g_ui->mission_mode && (!g_ui->mission_started || g_ui->outcome))) g_ui->state_functions::next_frame();
}

OPENBW_EXPORT(openbw_campaign_capabilities) const char* openbw_campaign_capabilities() {
	static a_string capabilities;
	if (capabilities.empty()) {
		for (int type = 1; type != 64; ++type) {
			if (state_functions::campaign_condition_supported(type)) capabilities += format("condition.%d\n", type);
			if (state_functions::campaign_action_supported(type)) capabilities += format("action.%d\n", type);
			if (state_functions::campaign_briefing_supported(type)) capabilities += format("briefing.%d\n", type);
		}
	}
	return capabilities.c_str();
}
OPENBW_EXPORT(openbw_mission_briefing) const char* openbw_mission_briefing() {
	if (!g_ui || !g_ui->mission_mode) return "";
	g_ui->mission_event_text.clear();
	for (const auto& briefing : g_ui->game_st.briefings) {
		int owner = g_ui->my_player;
		if (!briefing.enabled[owner] && !briefing.enabled[17] && !briefing.enabled.at(17 + g_ui->st.players[owner].force)) continue;
		for (const auto& action : briefing.actions) {
			if (!action.type) break;
			if (action.flags & 2) continue;
			if (!state_functions::campaign_briefing_supported(action.type)) error("unsupported mission briefing action %d", action.type);
			g_ui->mission_event_text += format("%d\t%d\t%d\t%d\t%d\t%d\t%d\t%d\n", action.type, action.string_index, action.sound_index, action.time_n, action.group_n, action.group2_n, action.num_n, action.extra_n);
		}
	}
	return g_ui->mission_event_text.c_str();
}
OPENBW_EXPORT(openbw_mission_begin) void openbw_mission_begin() {
	if (g_ui && g_ui->mission_mode) g_ui->mission_started = true;
}

OPENBW_EXPORT(openbw_mission_events) const char* openbw_mission_events() {
	return g_ui ? g_ui->mission_event_stream() : "";
}
OPENBW_EXPORT(openbw_mission_ack) void openbw_mission_ack(unsigned sequence) {
	if (g_ui) g_ui->acknowledge_mission_events(sequence);
}
OPENBW_EXPORT(openbw_mission_string) const char* openbw_mission_string(int index) {
	return g_ui && index ? g_ui->mission_string(index).c_str() : "";
}
OPENBW_EXPORT(openbw_mission_paused) int openbw_mission_paused() {
	return g_ui && g_ui->st.scripted_pause;
}
OPENBW_EXPORT(openbw_mission_countdown) int openbw_mission_countdown() {
	return g_ui && g_ui->mission_mode && g_ui->st.countdown_active ? g_ui->st.countdown_timer : -1;
}
OPENBW_EXPORT(openbw_mission_objectives) const char* openbw_mission_objectives() {
	return g_ui && g_ui->mission_objective_string ? g_ui->mission_string(g_ui->mission_objective_string).c_str() : "";
}
OPENBW_EXPORT(openbw_mission_objective_id) int openbw_mission_objective_id() {
	return g_ui && g_ui->mission_mode ? g_ui->mission_objective_string : 0;
}
OPENBW_EXPORT(openbw_mission_switch) int openbw_mission_switch(int index) {
	return g_ui && g_ui->mission_mode && index >= 0 && (size_t)index < g_ui->st.trigger_switches.size() &&
	       g_ui->st.trigger_switches[index];
}

// Read the authored victory condition, never the execution state of a running trigger.
// Only expose numeric totals for the player's own forces and stockpiles.
OPENBW_EXPORT(openbw_mission_goal) int openbw_mission_goal(int record, int slot, int goal) {
	if (!g_ui || !g_ui->mission_mode || record < 0 || (size_t)record >= g_ui->game_st.triggers.size()) return -1;
	const auto& trigger = g_ui->game_st.triggers[record];
	const int owner = g_ui->my_player;
	if (!trigger.enabled[owner] && !trigger.enabled[17] && !trigger.enabled.at(17 + g_ui->st.players[owner].force)) return -1;
	bool victory = false;
	for (const auto& action : trigger.actions) {
		if (!action.type) break;
		if (action.type == 1 && !(action.flags & 2)) { victory = true; break; }
	}
	if (!victory || slot < 0 || (size_t)slot >= trigger.conditions.size()) return -1;
	const auto& condition = trigger.conditions[slot];
	if (!condition.type || (condition.flags & 2)) return -1;
	const bool own = condition.group == owner || condition.group == 13;
	if (own && condition.num_n == 0 && condition.count_n > 0) {
		if (condition.type == 2) {
			if (goal) return condition.count_n;
			return g_ui->trigger_command_count(g_ui->st, owner, condition.group, condition.unit_id, true);
		}
		if (condition.type == 4 && (condition.extra_n == 0 || condition.extra_n == 1)) {
			if (goal) return condition.count_n;
			return condition.extra_n ? g_ui->st.current_gas[owner] : g_ui->st.current_minerals[owner];
		}
	}
	if (condition.type != 2 && condition.type != 3 && condition.type != 11) return -1;
	return goal ? 1 : g_ui->test_trigger_condition(condition, owner);
}
OPENBW_EXPORT(openbw_mission_next_scenario) int openbw_mission_next_scenario() {
	return g_ui && g_ui->mission_mode ? g_ui->st.next_scenario[g_ui->my_player] : 0;
}
OPENBW_EXPORT(openbw_mission_sound_duration) int openbw_mission_sound_duration(int index) {
	return g_ui ? g_ui->trigger_sound_duration(index) : 0;
}
OPENBW_EXPORT(openbw_mission_transmission_time) int openbw_mission_transmission_time(int base, int adjustment, int modifier) {
	if (!g_ui) return 0;
	trigger::action action{};
	action.time_n = base;
	action.group2_n = adjustment;
	action.num_n = modifier;
	return g_ui->trigger_transmission_duration(action);
}
OPENBW_EXPORT(openbw_mission_play_sound) void openbw_mission_play_sound(int index, int channel) {
	if (g_ui && g_ui->mission_mode) g_ui->play_mission_sound(index, channel);
}
OPENBW_EXPORT(openbw_mission_unit_name) const char* openbw_mission_unit_name(int type) {
	static a_string name;
	name = g_ui && type >= 0 && type < 228 ? g_ui->unit_name((UnitTypes)type) : "";
	return name.c_str();
}
OPENBW_EXPORT(openbw_mission_leaderboard) const char* openbw_mission_leaderboard() {
	static a_string result;
	result.clear();
	if (!g_ui || (g_ui->mission_leaderboard_unit < 0 && g_ui->mission_leaderboard_score < 0 && g_ui->mission_leaderboard_resource < 0)) return "";
	result = format("%d\t%d", g_ui->mission_leaderboard_title, g_ui->mission_leaderboard_unit);
	if (g_ui->mission_leaderboard_goal) result += format("\t%d", g_ui->mission_leaderboard_goal);
	result += '\n';
	for (int owner = 0; owner != 8; ++owner) {
		int controller = g_ui->st.players[owner].controller;
		if (controller != player_t::controller_occupied && !(g_ui->mission_leaderboard_computers && controller == player_t::controller_computer_game)) continue;
		int count;
		if (g_ui->mission_leaderboard_resource >= 0) count = (g_ui->mission_leaderboard_resource != 1 ? g_ui->st.current_minerals[owner] : 0) + (g_ui->mission_leaderboard_resource != 0 ? g_ui->st.current_gas[owner] : 0);
		else count = g_ui->mission_leaderboard_score == 7 ? g_ui->st.custom_score[owner] : g_ui->mission_leaderboard_kills ? g_ui->st.killed_unit_counts[owner][(UnitTypes)g_ui->mission_leaderboard_unit] : g_ui->trigger_command_count(g_ui->st, owner, owner, g_ui->mission_leaderboard_unit, true);
		if (g_ui->mission_leaderboard_remaining) count = std::max(0, g_ui->mission_leaderboard_goal - count);
		result += format("%d\t%d\n", owner, count);
	}
	return result.c_str();
}

// Render the current state into the framebuffer and process input. JS drives
// this from requestAnimationFrame, passing performance.now() so time-based UI
// effects (the target-ring blink, the click marker) are refresh-rate-independent
// — a frame counter would run twice as fast on a 120 Hz display.
OPENBW_EXPORT(openbw_render) void openbw_render(double now_ms) {
	if (g_ui) { g_ui->ui_now = now_ms; g_ui->update(); }
}

// The current command card as "title\nKEY\tLabel\tEN\n…" — the JS host renders it.
OPENBW_EXPORT(openbw_card) const char* openbw_card() {
	return g_ui ? g_ui->card_text.c_str() : "";
}

OPENBW_EXPORT(openbw_shortcut_card) const char* openbw_shortcut_card() {
	static a_string text;
	text.clear();
	if (!g_ui) return "";
	g_ui->refresh_card(true);
	auto* unit = g_ui->primary_selected();
	text = format("%d\t%d\t%d\n", unit ? (int)unit->unit_type->id : -1,
	              g_ui->menu, unit ? (int)g_ui->unit_race(unit) : -1);
	size_t start = g_ui->card_text.find('\n');
	if (start != a_string::npos) text += g_ui->card_text.substr(start + 1);
	g_ui->refresh_card();
	return text.c_str();
}

// Producer status "<progress%>\t<name>…" (empty if not training) — rebuilt per call.
OPENBW_EXPORT(openbw_status) const char* openbw_status() {
	return g_ui ? g_ui->build_status() : "";
}

// "minerals\tgas\tsupply_used\tsupply_max" for the resource HUD.
OPENBW_EXPORT(openbw_resources) const char* openbw_resources() {
	return g_ui ? g_ui->resources() : "";
}

// Pointer mode so JS can pick a cursor: 0 normal, 1 targeting, 2 placing.
OPENBW_EXPORT(openbw_cursor) int openbw_cursor() {
	return g_ui ? g_ui->cursor() : 0;
}

OPENBW_EXPORT(openbw_set_touch_controls) void openbw_set_touch_controls(int enabled) {
	if (!g_ui || g_ui->touch_controls == (enabled != 0)) return;
	g_ui->touch_controls = enabled != 0;
	g_ui->menu = 0;
	g_ui->refresh_card();
}

OPENBW_EXPORT(openbw_set_command_presentation) void openbw_set_command_presentation(int commands, int buildings, int unavailable) {
	if (commands < 1 || commands > 2 || buildings < 1 || buildings > 2 || unavailable < 1 || unavailable > 2)
		error("invalid interface presentation");
	if (!g_ui) return;
	if (g_ui->command_presentation == commands && g_ui->building_presentation == buildings &&
	    g_ui->unavailable_presentation == unavailable) return;
	if (g_ui->building_presentation != buildings) g_ui->menu = 0;
	g_ui->command_presentation = commands;
	g_ui->building_presentation = buildings;
	g_ui->unavailable_presentation = unavailable;
	g_ui->refresh_card();
}

OPENBW_EXPORT(openbw_minimap_right) void openbw_minimap_right(int enabled) {
	if (g_ui) g_ui->minimap_right = enabled != 0;
}
OPENBW_EXPORT(openbw_center_selection) void openbw_center_selection() {
	if (g_ui) g_ui->center_on_selection();
}

OPENBW_EXPORT(openbw_assist) void openbw_assist(int army, int repeat, int restore) {
	if (!g_ui) return;
	g_ui->prefer_army = army;
	g_ui->repeat_build = repeat;
	g_ui->restore_builder = restore;
}
OPENBW_EXPORT(openbw_touch_select) int openbw_touch_select(int action) {
	return g_ui && g_ui->touch_select(action);
}
OPENBW_EXPORT(openbw_touch_box) void openbw_touch_box(int active) {
	if (g_ui) g_ui->selecting_box = active;
}
OPENBW_EXPORT(openbw_target_hint) const char* openbw_target_hint() {
	return g_ui ? g_ui->target_hint() : "";
}
OPENBW_EXPORT(openbw_placement_point) int openbw_placement_point(int axis) {
	if (!g_ui) return 0;
	if (axis == 2) return g_ui->view_width;
	auto point = g_ui->touch_placement_position - g_ui->screen_pos;
	return axis ? point.y : point.x;
}
OPENBW_EXPORT(openbw_activity) const char* openbw_activity(int group) {
	static a_string text;
	text.clear();
	if (!g_ui || g_ui->spectator) return "";
	if (group >= 0 && group < 10) {
		for (auto uid : g_ui->groups[group]) {
			auto* u = g_ui->get_unit(uid);
			if (u && u->owner == g_ui->my_player && !g_ui->unit_dying(u))
				text += format("%d\t%s\n", (int)u->unit_type->id, g_ui->unit_name(u->unit_type->id));
		}
	} else if (group == -1) {
		for (auto* u : ptr(g_ui->st.player_units[g_ui->my_player])) {
			if (g_ui->unit_dying(u) || u->build_queue.empty()) continue;
			for (auto* item : u->build_queue)
				text += format("%d\t%s\n", (int)item->id, g_ui->unit_name(item->id));
		}
	} else if (group == -2) {
		for (auto pos : g_ui->attack_history) text += format("%d\t%d\n", pos.x, pos.y);
	}
	return text.c_str();
}
OPENBW_EXPORT(openbw_center_at) void openbw_center_at(int x, int y) {
	if (g_ui && g_ui->is_in_map_bounds(xy(x,y))) g_ui->center_on(xy(x,y));
}

// Snap only empty taps, and only to our own visible selectable units.
OPENBW_EXPORT(openbw_touch_snap) int openbw_touch_snap(int mx, int my, int radius) {
	xy pos;
	if (!g_ui || radius <= 0 || g_ui->minimap_point(mx, my, pos) ||
	    g_ui->select_get_unit_at(g_ui->screen_to_map(mx, my))) return 0;
	for (int r = 2; r <= std::min(radius, 48); r += 2) {
		for (int x : {-r, 0, r}) for (int y : {-r, 0, r}) {
			if ((!x && !y) || mx + x < 0 || my + y < 0 || mx + x >= g_ui->screen_width ||
			    my + y >= g_ui->screen_height || g_ui->minimap_point(mx+x, my+y, pos)) continue;
			auto* u = g_ui->select_get_unit_at(g_ui->screen_to_map(mx+x, my+y));
			if (u && u->owner == g_ui->my_player && !g_ui->unit_hidden_by_fog(u) && g_ui->unit_can_be_selected(u))
				return (x + 64) | ((y + 64) << 8);
		}
	}
	return 0;
}

// 0: normal tap, 1: select, 2: order issued, 3: native smart order.
OPENBW_EXPORT(openbw_touch_context) int openbw_touch_context(int mx, int my, int held, int queued,
		int resume, int heal, int board, int follow, int resource, int mechanical) {
	xy pos;
	if (!g_ui || !g_ui->touch_controls || g_ui->paused || g_ui->spectator || g_ui->targeting ||
	    g_ui->pending_build || g_ui->menu || g_ui->minimap_point(mx, my, pos)) return 0;
	auto* unit = g_ui->primary_selected();
	if (!unit || unit->owner != g_ui->my_player || g_ui->ut_building(unit)) return 0;
	pos = g_ui->screen_to_map(mx, my);
	auto* target = g_ui->select_get_unit_at(pos);
	if (!target || unit == target || g_ui->unit_hidden_by_fog(target)) return 0;
	const bool own = target->owner == g_ui->my_player;
	auto issue = [&](Orders order, bool ground = false) {
		if (!g_ui->unit_can_receive_order(unit, g_ui->get_order_type(order), g_ui->my_player)) return 1;
		if (order == Orders::MedicHeal) g_ui->sync_subgroup();
		else g_ui->sync_selection();
		g_ui->cmd_order(order, pos, ground ? nullptr : target, queued);
		g_ui->flash_target(target);
		g_ui->play_unit_ack(unit, unit->unit_type->first_yes_sound, unit->unit_type->last_yes_sound);
		return 2;
	};
	if (g_ui->ut_worker(unit) && (g_ui->unit_is_mineral_field(target) ||
	    (own && g_ui->unit_is_refinery(target->unit_type) && g_ui->u_completed(target)))) {
		if (resource == 2 && !held) return issue(Orders::Move, true);
		return (resource != 0) != !!held ? 1 : 3;
	}
	if (!own) return 0;
	if (g_ui->touch_repair_target(target)) {
		if (g_ui->unit_provides_space(target) || !mechanical) return 0;
		if (mechanical == 3) return held ? 1 : 3;
		if (held) return 3;
		return mechanical == 1 ? 1 : issue(Orders::Follow);
	}
	if (!g_ui->u_completed(target) && g_ui->ut_building(target) && g_ui->unit_is(unit, UnitTypes::Terran_SCV)
	    && g_ui->unit_race(target) == race_t::terran) return !!resume != !!held ? 3 : 1;
	if (g_ui->unit_is(unit, UnitTypes::Terran_Medic) && g_ui->medic_can_heal_target(unit, target)) {
		if (!held && heal == 2) return issue(Orders::Follow);
		if (!!heal == !!held) return 1;
		if (!g_ui->selected_medic_can_heal(true)) { g_ui->raise_error(a_string("Not enough energy")); return 2; }
		return issue(Orders::MedicHeal);
	}
	if (g_ui->unit_provides_space(target) && g_ui->unit_can_load_target(target, unit))
		return !!board != !!held ? issue(Orders::EnterTransport) : 1;
	if (!g_ui->ut_building(target) && follow) return held ? 1 : issue(Orders::Follow);
	return 0;
}

// Only resolve ambiguous SCV taps. All other taps follow the normal input path.
OPENBW_EXPORT(openbw_touch_scv) int openbw_touch_scv(int mx, int my, int mode, int held, int queued) {
	if (!g_ui || !g_ui->touch_controls || g_ui->paused || g_ui->spectator ||
	    g_ui->targeting || g_ui->pending_build || g_ui->menu || g_ui->current_selection.empty()) return 0;
	xy pos;
	if (g_ui->minimap_point(mx, my, pos)) return 0;
	pos = g_ui->screen_to_map(mx, my);
	auto* target = g_ui->select_get_unit_at(pos);
	if (!g_ui->touch_repair_target(target)) return 0;
	if (mode == 2 && !held && target->owner == g_ui->my_player) return 1;
	const bool enter = mode == 1 ? !held : held && mode == 0;
	if (!enter || !g_ui->unit_provides_space(target)) return 0;
	for (auto uid : g_ui->current_selection) {
		auto* u = g_ui->get_unit(uid);
		if (!u || !g_ui->unit_is(u, UnitTypes::Terran_SCV) || !g_ui->unit_can_load_target(target, u) ||
		    !g_ui->unit_can_receive_order(u, g_ui->get_order_type(Orders::EnterTransport), g_ui->my_player)) continue;
		g_ui->sync_selection();
		g_ui->cmd_order(Orders::EnterTransport, pos, target, queued != 0);
		g_ui->flash_target(target);
		g_ui->play_unit_ack(u, u->unit_type->first_yes_sound, u->unit_type->last_yes_sound);
		return 2;
	}
	return 0;
}

OPENBW_EXPORT(openbw_touch_button) int openbw_touch_button(int mouse_x, int mouse_y) {
	if (!g_ui || g_ui->pending_build || g_ui->targeting || !g_ui->primary_selected()) return 1;
	xy minimap_position;
	if (g_ui->minimap_point(mouse_x, mouse_y, minimap_position)) return 1;
	unit_t* target = g_ui->select_get_unit_at(g_ui->screen_to_map(mouse_x, mouse_y));
	if (g_ui->touch_repair_target(target)) return 3;
	if (target && !g_ui->unit_hidden_by_fog(target) && target->owner == g_ui->my_player) return 1;
	return 3;
}

OPENBW_EXPORT(openbw_touch_attack_move_available) int openbw_touch_attack_move_available() {
	return g_ui && g_ui->touch_attack_move_available();
}

OPENBW_EXPORT(openbw_touch_attack_move) int openbw_touch_attack_move(int mouse_x, int mouse_y, int queued) {
	return g_ui && g_ui->touch_attack_move(mouse_x, mouse_y, queued != 0);
}

OPENBW_EXPORT(openbw_preview_placement) void openbw_preview_placement(int mouse_x, int mouse_y) {
	if (g_ui) g_ui->preview_placement(mouse_x, mouse_y);
}
OPENBW_EXPORT(openbw_placement_flags) int openbw_placement_flags() {
	return g_ui && g_ui->pending_build ? 1 | (g_ui->pending_addon ? 2 : 0) | (g_ui->touch_placement_ready ? 4 : 0) : 0;
}
OPENBW_EXPORT(openbw_placement_contains) int openbw_placement_contains(int mouse_x, int mouse_y) {
	return g_ui && g_ui->placement_contains(mouse_x, mouse_y) ? 1 : 0;
}

// Render a command-button icon (frame == unit id) to RGBA; returns a pointer into
// wasm memory valid until the next call, with the size in openbw_icon_w/h.
OPENBW_EXPORT(openbw_icon) const uint8_t* openbw_icon(int frame) {
	return g_ui ? g_ui->render_icon(frame) : nullptr;
}
OPENBW_EXPORT(openbw_icon_w) int openbw_icon_w() { return g_ui ? g_ui->icon_w : 0; }
OPENBW_EXPORT(openbw_icon_h) int openbw_icon_h() { return g_ui ? g_ui->icon_h : 0; }

OPENBW_EXPORT(openbw_command_icon) const uint8_t* openbw_command_icon(int frame) {
	return g_ui ? g_ui->render_command_icon(frame) : nullptr;
}

// Resource-HUD icon (0 = minerals, 1 = gas) to RGBA; same size convention as openbw_icon.
OPENBW_EXPORT(openbw_res_icon) const uint8_t* openbw_res_icon(int which) {
	return g_ui ? g_ui->render_res_icon(which) : nullptr;
}

// Production progress bar (percent, target width) rendered like the in-world health bar,
// as RGBA; actual size in openbw_progress_bar_w/h.
OPENBW_EXPORT(openbw_progress_bar) const uint8_t* openbw_progress_bar(int percent, int width) {
	return g_ui ? g_ui->render_progress_bar(percent, width) : nullptr;
}
OPENBW_EXPORT(openbw_progress_bar_w) int openbw_progress_bar_w() { return g_ui ? g_ui->pbar_w : 0; }
OPENBW_EXPORT(openbw_progress_bar_h) int openbw_progress_bar_h() { return g_ui ? g_ui->pbar_h : 0; }

// Edge-scroll direction for the cursor: 0 none, 1 N, 2 NE, 3 E, 4 SE, 5 S, 6 SW, 7 W, 8 NW.
OPENBW_EXPORT(openbw_edge) int openbw_edge() { return g_ui ? g_ui->edge_dir : 0; }

// Last blocked-command reason as "seq\tmessage" — the host shows a toast when seq changes.
OPENBW_EXPORT(openbw_error) const char* openbw_error() { return g_ui ? g_ui->error_status() : ""; }

// System message log (eliminations…), newline-separated. Empty when there's nothing to show.
OPENBW_EXPORT(openbw_messages) const char* openbw_messages() { return g_ui ? g_ui->game_messages() : ""; }

// Read-only debug dump of the primary selected unit (window.__bw.x.openbw_debug_dump).
OPENBW_EXPORT(openbw_debug_dump) const char* openbw_debug_dump() {
	static a_string result;
	if (!g_ui) return "";
	result = g_ui->debug_dump();
	result += format("drag_selecting=%d\n", g_ui->is_drag_selecting ? 1 : 0);
	if (g_ui->pending_build) result += format("\nplacement=%d,%d,%d,%d\n", (int)g_ui->pending_build->id,
		g_ui->touch_placement_ready ? g_ui->touch_placement_position.x : -1,
		g_ui->touch_placement_ready ? g_ui->touch_placement_position.y : -1, g_ui->touch_placement_ready ? 1 : 0);
	result += format("camera=%d,%d\n", g_ui->screen_pos.x, g_ui->screen_pos.y);
	return result.c_str();
}

// Vision tripwire: nonzero = abnormal fog/shared-vision/cheat state (see sandbox.h).
OPENBW_EXPORT(openbw_vision_anomaly) int openbw_vision_anomaly() { return g_ui ? g_ui->vision_anomaly() : 0; }

// Selection wireframes: one line per selected unit; per-unit RGBA in a wire_box() square
// (64 for a single selection's big console wireframe, 32 for group tiles).
OPENBW_EXPORT(openbw_wires) const char* openbw_wires() { return g_ui ? g_ui->wires() : ""; }
OPENBW_EXPORT(openbw_selected_unit_type) int openbw_selected_unit_type() {
	auto* unit = g_ui ? g_ui->primary_selected() : nullptr;
	return unit ? (int)unit->unit_type->id : -1;
}
OPENBW_EXPORT(openbw_wire_rgba) const uint8_t* openbw_wire_rgba(int i) { return g_ui ? g_ui->render_wireframe((size_t)i) : nullptr; }
OPENBW_EXPORT(openbw_wire_box) int openbw_wire_box() { return g_ui ? g_ui->wire_box() : 32; }

// External cursor + view zoom support: the host renders the frame at window/zoom
// and upscales; the cursor is drawn in a native-resolution host overlay and the
// engine draws the minimap at 1/scale so both keep a constant on-screen size.
OPENBW_EXPORT(openbw_cursor_rgba) const uint8_t* openbw_cursor_rgba() { return g_ui ? g_ui->cursor_rgba() : nullptr; }
OPENBW_EXPORT(openbw_cursor_box) int openbw_cursor_box() { return g_ui ? (int)g_ui->cursor_box() : 128; }
OPENBW_EXPORT(openbw_set_external_cursor) void openbw_set_external_cursor(int on) { if (g_ui) g_ui->external_cursor = on != 0; }
OPENBW_EXPORT(openbw_set_view_scale) void openbw_set_view_scale(double s) { if (g_ui) g_ui->minimap_scale = s >= 1 ? s : 1; }
OPENBW_EXPORT(openbw_set_minimap_size) void openbw_set_minimap_size(int pixels) {
	if (pixels < 0 || pixels > 1024) error("invalid minimap size");
	if (g_ui) g_ui->minimap_target_size = pixels;
}
// Render through gaps beside the console but keep the visible battlefield
// as the camera's center and bottom scrolling limit.
OPENBW_EXPORT(openbw_set_hud_insets) void openbw_set_hud_insets(int side, int bottom, int overdraw) {
	if (!g_ui) return;
	if (side < 0 || bottom < 0 || overdraw < 0 || overdraw >= (int)g_ui->screen_height ||
	    side >= (int)g_ui->screen_width || bottom >= (int)g_ui->screen_height) error("invalid HUD insets");
	g_ui->minimap_inset = {side, bottom};
	g_ui->view_overdraw = overdraw;
	g_ui->view_height = g_ui->screen_height - overdraw;
}
OPENBW_EXPORT(openbw_view_height) int openbw_view_height() {
	return g_ui ? (int)g_ui->view_height : 0;
}
OPENBW_EXPORT(openbw_minimap_bounds) int openbw_minimap_bounds(int field) {
	if (field < 0 || field > 3) error("invalid minimap bounds field");
	if (!g_ui) return 0;
	auto area = g_ui->get_minimap_area();
	return field == 0 ? area.from.x : field == 1 ? area.from.y :
	       field == 2 ? area.to.x - area.from.x : area.to.y - area.from.y;
}
OPENBW_EXPORT(openbw_set_external_minimap) void openbw_set_external_minimap(int enabled) {
	if (g_ui) { g_ui->external_minimap = enabled != 0; g_ui->is_moving_minimap = false; }
}
OPENBW_EXPORT(openbw_external_minimap) const uint8_t* openbw_external_minimap() {
	return g_ui ? g_ui->render_external_minimap() : nullptr;
}
OPENBW_EXPORT(openbw_external_minimap_width) int openbw_external_minimap_width() { return g_ui ? g_ui->external_minimap_width : 0; }
OPENBW_EXPORT(openbw_external_minimap_height) int openbw_external_minimap_height() { return g_ui ? g_ui->external_minimap_height : 0; }
OPENBW_EXPORT(openbw_external_minimap_pointer) void openbw_external_minimap_pointer(double x, double y, int button) {
	if ((button != 1 && button != 3) || !std::isfinite(x) || !std::isfinite(y)) error("invalid minimap input");
	if (g_ui) g_ui->external_minimap_pointer(x, y, button);
}
OPENBW_EXPORT(openbw_set_hud_cursor) void openbw_set_hud_cursor(int enabled) { if (g_ui) g_ui->hud_cursor = enabled != 0; }
OPENBW_EXPORT(openbw_set_edge_scroll_direction) void openbw_set_edge_scroll_direction(int direction) {
	if (direction < -1 || direction > 8) error("invalid edge-scroll direction");
	if (g_ui) g_ui->requested_edge_dir = direction;
}

namespace {
struct classic_frame_data {
	bool loaded = false;
	int width = 0, height = 0;
	a_vector<uint8_t> rgba;
};
std::array<classic_frame_data, 3> classic_frames;
int classic_frame_race = 1;
}
OPENBW_EXPORT(openbw_classic_frame) const uint8_t* openbw_classic_frame(int race) {
	if (race < 0 || race > 2 || !g_loader) error("invalid classic console race");
	classic_frame_race = race;
	auto& frame = classic_frames[race];
	if (!frame.loaded) {
		frame.loaded = true;
		const char* names[] = {"game\\zconsole.pcx", "game\\tconsole.pcx", "game\\pconsole.pcx"};
		bool found = false;
		for (auto& archive : g_loader->mpqs) if (archive.mpq.file_exists(names[race])) { found = true; break; }
		if (!found) return nullptr;
		a_vector<uint8_t> bytes;
		(*g_loader)(bytes, names[race]);
		auto pcx = load_pcx_data(bytes);
		if (pcx.width != 640 || pcx.height != 480 ||
		    bytes.size() < 769 || bytes[bytes.size() - 769] != 12) error("unsupported classic console image");
		frame.width = (int)pcx.width;
		frame.height = (int)pcx.height;
		frame.rgba.resize(pcx.width * pcx.height * 4);
		const auto* palette = bytes.data() + bytes.size() - 768;
		for (size_t pixel = 0; pixel != pcx.data.size(); ++pixel) {
			int index = pcx.data[pixel];
			frame.rgba[pixel * 4] = palette[index * 3];
			frame.rgba[pixel * 4 + 1] = palette[index * 3 + 1];
			frame.rgba[pixel * 4 + 2] = palette[index * 3 + 2];
			frame.rgba[pixel * 4 + 3] = 255;
		}
	}
	return frame.rgba.empty() ? nullptr : frame.rgba.data();
}
OPENBW_EXPORT(openbw_classic_frame_width) int openbw_classic_frame_width() { return classic_frames[classic_frame_race].width; }
OPENBW_EXPORT(openbw_classic_frame_height) int openbw_classic_frame_height() { return classic_frames[classic_frame_race].height; }

// Debug JS API for console/automation testing: list units, select by id (see sandbox.h).
OPENBW_EXPORT(openbw_debug_units) const char* openbw_debug_units() { return g_ui ? g_ui->debug_units() : ""; }
OPENBW_EXPORT(openbw_debug_select) void openbw_debug_select(int id, int add) { if (g_ui) g_ui->debug_select(id, add); }
OPENBW_EXPORT(openbw_debug_set_life) void openbw_debug_set_life(int id, int hp, int shields) { if (g_ui) g_ui->debug_set_life(id, hp, shields); }
OPENBW_EXPORT(openbw_debug_build_check) int openbw_debug_build_check(int type, int map_x, int map_y) {
	if (!g_ui || type < 0 || type >= 228) return 0;
	unit_t* worker = g_ui->primary_selected();
	if (!worker) return 0;
	const unit_type_t* building = g_ui->get_unit_type((UnitTypes)type);
	int result = g_ui->unit_build_order_valid(worker, g_ui->get_order_type(g_ui->kit.build_order), building, g_ui->my_player) ? 1 : 0;
	if (g_ui->can_place_building(worker, g_ui->my_player, building, xy(map_x, map_y), false, false)) result |= 2;
	return result;
}

// Cancel the build-queue slot a status chip was clicked on (0 = the one in progress).
OPENBW_EXPORT(openbw_cancel) void openbw_cancel(int slot) { if (g_ui) g_ui->cancel_queue_slot(slot); }

// Toggle the selected-unit order/rally line overlay (off by default).
OPENBW_EXPORT(openbw_set_order_lines) void openbw_set_order_lines(int on) {
	if (g_ui) g_ui->show_order_lines = on != 0;
}

// Freeze game input (selection/orders/hotkeys and their sounds/markers) while paused.
OPENBW_EXPORT(openbw_set_paused) void openbw_set_paused(int on) {
	if (g_ui) g_ui->paused = on != 0;
}

// --- deterministic command stream (lockstep multiplayer) --------------------
// Local input is serialised to BW command bytes rather than applied directly. The host
// drains them each frame, schedules them for a later frame, ships them to peers, and every
// peer applies the identical stream via openbw_apply — keeping all sims bit-identical.
// The buffer holds framed records: [u16 len][opcode][payload].

OPENBW_EXPORT(openbw_out_ptr) const uint8_t* openbw_out_ptr() {
	return g_ui && !g_ui->outgoing.empty() ? g_ui->outgoing.data() : nullptr;
}
OPENBW_EXPORT(openbw_out_len) int openbw_out_len() { return g_ui ? (int)g_ui->outgoing.size() : 0; }
OPENBW_EXPORT(openbw_out_clear) void openbw_out_clear() { if (g_ui) g_ui->outgoing.clear(); }

// Scratch buffer the host writes a peer's batch into before calling openbw_apply.
namespace { a_vector<uint8_t> g_inbuf; }
OPENBW_EXPORT(openbw_in_ptr) uint8_t* openbw_in_ptr(int len) {
	if (len < 0) len = 0;
	g_inbuf.resize((size_t)len);
	return g_inbuf.empty() ? nullptr : g_inbuf.data();
}

OPENBW_EXPORT(openbw_activate_command) int openbw_activate_command(int len) {
	if (len < 1 || len > 160 || (size_t)len > g_inbuf.size()) error("invalid interface command identity");
	if (!g_ui || g_ui->paused || (g_ui->mission_mode &&
	    (!g_ui->mission_started || g_ui->outcome || g_ui->st.scripted_pause))) return 0;
	a_string id((const char*)g_inbuf.data(), (size_t)len);
	g_ui->refresh_card();
	return g_ui->run_command(0, id) ? 1 : -1;
}

// Post a chat/system line (bytes in the openbw_in_ptr scratch buffer) to the message log.
OPENBW_EXPORT(openbw_post_message) void openbw_post_message(int len) {
	if (g_ui && len > 0 && (size_t)len <= g_inbuf.size())
		g_ui->post_message(a_string((const char*)g_inbuf.data(), (size_t)len));
}
// Apply `len` bytes of framed commands as `owner`. Must be called on every peer for every
// player, in the same order, on the same frame.
OPENBW_EXPORT(openbw_apply) void openbw_apply(int owner, int len) {
	if (g_ui && g_ui->mission_mode && (!g_ui->mission_started || g_ui->outcome || g_ui->st.scripted_pause || owner != g_ui->my_player)) return;
	if (g_ui && len > 0 && (size_t)len <= g_inbuf.size())
		g_ui->apply_commands(owner, g_inbuf.data(), (size_t)len);
}

// Multiplayer init: the host writes the slot list into the openbw_in_ptr scratch buffer as
// int32 pairs [slot, race, slot, race, …] first, then calls this. Every peer must pass an
// identical list and load the same map, or the initial states differ and lockstep breaks
// at frame 0. (int is 32-bit on wasm32, so the pairs read back directly.)
OPENBW_EXPORT(openbw_init_mp) void openbw_init_mp(int width, int height, int my_slot, int n) {
	if (n <= 0 || g_inbuf.size() < (size_t)n * 2 * sizeof(int)) return;
	a_vector<mp_slot> slots;
	const int* p = (const int*)g_inbuf.data();
	for (int i = 0; i != n; ++i) slots.push_back(mp_slot{p[2 * i], (race_t)p[2 * i + 1]});
	init_game(width, height, my_slot, slots.data(), slots.size());
}

#ifdef OPENBW_WITH_BOT
// Computer opponent (web/bot/bot_view.cpp): attach a BWAPI read-view over THIS
// sandbox's live state so a bot can drive player `slot`. Compiled ONLY into the
// vs-computer module (openbw-bot.wasm, built with -DOPENBW_WITH_BOT); the clean
// openbw.wasm never sees this and is byte-identical. Call after openbw_init_mp.
extern "C" void bot_view_attach(void* state_ptr, int slot);
OPENBW_EXPORT(openbw_bot_attach) void openbw_bot_attach(int slot) {
	if (g_ui) bot_view_attach(&g_ui->player.st(), slot);
}
#endif

// 0 undecided, 1 victory, 2 defeat. Both peers derive this from the shared deterministic
// sim, so they agree without exchanging anything.
OPENBW_EXPORT(openbw_outcome) int openbw_outcome() { return g_ui ? g_ui->outcome : 0; }

// Number of start locations on the loaded map. The host picks starting slots before the
// map is parsed (start locations aren't known that early), so it works from a table; this
// lets the host verify that table at runtime instead of trusting it silently.
OPENBW_EXPORT(openbw_start_locations) int openbw_start_locations() {
	if (!g_ui) return 0;
	int n = 0;
	for (size_t i = 0; i != 8; ++i) if (g_ui->game_st.start_locations[i] != xy()) ++n;
	return n;
}

// Loaded-map metadata for the lobby info line + a runtime cross-check of the host's
// table (like openbw_start_locations). Tileset index: 0 Badlands, 1 Space, 2
// Installation, 3 Ashworld, 4 Jungle, 5 Desert, 6 Ice, 7 Twilight.
OPENBW_EXPORT(openbw_map_w) int openbw_map_w() { return g_ui ? (int)g_ui->game_st.map_tile_width : 0; }
OPENBW_EXPORT(openbw_map_h) int openbw_map_h() { return g_ui ? (int)g_ui->game_st.map_tile_height : 0; }
OPENBW_EXPORT(openbw_map_tileset) int openbw_map_tileset() { return g_ui ? (int)g_ui->game_st.tileset_index : 0; }
OPENBW_EXPORT(openbw_map_name) const char* openbw_map_name() { return g_ui ? g_ui->game_st.scenario_name.c_str() : ""; }

// Serialise the recorded game as a BW .rep and hand back the bytes. Returns 0 if nothing
// was recorded. The result stays valid until the next call.
OPENBW_EXPORT(openbw_save_replay) const uint8_t* openbw_save_replay() {
	if (!g_ui || !g_ui->rep_on) return nullptr;
	g_ui->rep_out.clear();
	// vector_writer only writes into already-reserved capacity (its left() is
	// capacity - size) and throws otherwise, so size the buffer up front.
	size_t hist = 0;
	for (auto& v : g_ui->rep.history) hist += v.size();
	g_ui->rep_out.reserve(g_ui->rep.map_data_size + hist + (size_t)(1 << 20));
	auto w = data_loading::make_vector_writer(g_ui->rep_out);
	replay_saver_functions(g_ui->rep).save_replay(g_ui->player.st().current_frame, w);
	return g_ui->rep_out.data();
}
OPENBW_EXPORT(openbw_replay_len) int openbw_replay_len() { return g_ui ? (int)g_ui->rep_out.size() : 0; }

// Resign: concede the game. Routed through the command stream so a 1v1 stays in lockstep.
OPENBW_EXPORT(openbw_resign) void openbw_resign() { if (g_ui) g_ui->resign(); }

// End-game score for the game-over screen (see play_ui::stats_text for the format).
OPENBW_EXPORT(openbw_stats) const char* openbw_stats() { return g_ui ? g_ui->stats_text() : ""; }

// Reveal the whole map (fog_player < 0 turns off fog rendering). Render-only, no sim
// effect — used by the game-over "Look at map" so you can review the final board.
OPENBW_EXPORT(openbw_reveal_map) void openbw_reveal_map() { if (g_ui) g_ui->fog_player = -1; }

// Spectator mode (bot-vs-bot): no unit-ack voices, and the resource HUD follows the
// selected unit's owner. Render/UI only — no sim effect.
OPENBW_EXPORT(openbw_set_spectator) void openbw_set_spectator(int on) { if (g_ui) g_ui->spectator = on != 0; }

// Debug: force the outcome (1 victory, 2 defeat) to exercise the game-over screen without
// playing to elimination. Bypasses the competitive gate, so it works in single-player too.
OPENBW_EXPORT(openbw_debug_outcome) void openbw_debug_outcome(int v) { if (g_ui) g_ui->outcome = v; }

OPENBW_EXPORT(openbw_debug_resources) void openbw_debug_resources(int minerals, int gas) {
	if (!g_ui) return;
	g_ui->st.current_minerals[g_ui->my_player] = minerals;
	g_ui->st.current_gas[g_ui->my_player] = gas;
}

OPENBW_EXPORT(openbw_frame) int openbw_frame() { return g_ui ? (int)g_ui->st.current_frame : 0; }

// Desync probe (shared implementation in sandbox.h, so native and wasm can't disagree).
// Peers compare it periodically; any divergence means the sims have drifted.
OPENBW_EXPORT(openbw_checksum) unsigned openbw_checksum() {
	return g_ui ? sim_checksum(g_ui->st) : 0;
}
