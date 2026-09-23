"use client";
import React from "react";
import type { GameView } from "@/lib/games/client";
import { ChessBoard } from "./ChessBoard";
import { Connect4Board } from "./Connect4Board";
import { EightBallBoard } from "./EightBallBoard";
import { EstatesBoard } from "./EstatesBoard";
import { TicTacToeBoard } from "./TicTacToeBoard";
import { HokmBoard } from "./HokmBoard";
import { UnoBoard } from "./UnoBoard";
import { BackgammonBoard } from "./BackgammonBoard";
import {
  c4FromState,
  chessFromState,
  ebFromState,
  estatesFromState,
  hokmFromState,
  tttFromState,
  unoFromState,
  backgammonFromState,
  useGameActions,
} from "./game-ui";

/**
 * Which board a session draws — the ONE place a kind is named in the UI.
 *
 * The card in the thread and the sheet in the hub are two windows on the same
 * session, so they must never disagree about what a kind looks like; giving
 * them one dispatcher is cheaper than keeping two branches honest. It is also
 * exactly the fourth touch docs/GAMES.md promises when a game is added: engine,
 * registry, board, and a line here.
 *
 * An unknown or malformed state draws nothing (the caller keeps its status
 * line) — a retired engine, or a state this build cannot parse, leaves a card
 * that still says what the game was and how it ended.
 */
export type GameActions = ReturnType<typeof useGameActions>;

export function GameBoard({
  view,
  actions,
  size,
}: {
  view: GameView;
  actions: GameActions;
  /** "card" fits inside a bubble; "full" is the hub/board surface size. */
  size?: "card" | "full";
}) {
  if (view.kind === "tictactoe") {
    const ttt = tttFromState(view.state);
    if (!ttt) return null;
    return (
      <TicTacToeBoard
        board={ttt.board}
        yourSeat={view.yourSeat}
        winningLine={ttt.line}
        playable={actions.playable}
        pendingCell={actions.pendingCell}
        onPlay={actions.play}
        size={size}
      />
    );
  }

  if (view.kind === "connect4") {
    const c4 = c4FromState(view.state);
    if (!c4) return null;
    return (
      <Connect4Board
        board={c4.board}
        yourSeat={view.yourSeat}
        players={view.players}
        turnSeat={view.turnSeat}
        winningLine={c4.line}
        playable={actions.playable}
        pendingColumn={actions.pendingColumn}
        onPlay={actions.playColumn}
        size={size}
      />
    );
  }

  if (view.kind === "chess") {
    const chessState = chessFromState(view.state);
    if (!chessState) return null;
    return (
      <ChessBoard
        state={chessState}
        yourSeat={view.yourSeat}
        players={view.players}
        turnSeat={view.turnSeat}
        playable={actions.playable}
        pending={actions.chessPending}
        onMove={actions.playChess}
        size={size}
      />
    );
  }

  // One board for both Hokm variants: the same felt, the same trick rules, and
  // a table that seats four or two depending on what the state says.
  if (view.kind === "hokm" || view.kind === "hokm2") {
    const hokm = hokmFromState(view.state);
    if (!hokm) return null;
    return (
      <HokmBoard
        game={hokm}
        yourSeat={view.yourSeat}
        turnSeat={view.turnSeat}
        players={view.players}
        playable={actions.playable}
        onMove={actions.playHokm as (move: Record<string, unknown>) => void}
        size={size}
      />
    );
  }

  // One board for both UNO variants: the same table, the same deck, and a felt
  // that seats four or two depending on what the state says.
  if (view.kind === "uno" || view.kind === "uno2") {
    const uno = unoFromState(view.state);
    if (!uno) return null;
    return (
      <UnoBoard
        game={uno}
        yourSeat={view.yourSeat}
        turnSeat={view.turnSeat}
        players={view.players}
        playable={actions.playable}
        onMove={actions.playUno as (move: Record<string, unknown>) => void}
        size={size}
      />
    );
  }

  // Backgammon: one board, twenty-four points, and a bar. The reader hides
  // nothing (the dice already thrown are public) but it does hand the board the
  // bar and bear-off counts it would otherwise have to recount from the points.
  if (view.kind === "backgammon") {
    const table = backgammonFromState(view.state);
    if (!table) return null;
    return (
      <BackgammonBoard
        game={table}
        yourSeat={view.yourSeat}
        turnSeat={view.turnSeat}
        players={view.players}
        playable={actions.playable}
        onMove={actions.playBackgammon as (move: Record<string, unknown>) => void}
        size={size}
      />
    );
  }

  // Estates: the city board — one component for 2–8 chairs and every map;
  // the tiles, groups and palette all arrive in the state itself.
  if (view.kind === "estates") {
    const city = estatesFromState(view.state);
    if (!city) return null;
    return (
      <EstatesBoard
        game={city}
        state={view.state}
        yourSeat={view.yourSeat}
        players={view.players}
        playable={actions.playable}
        onMove={actions.playEstates}
        size={size}
      />
    );
  }

  if (view.kind === "eightball") {
    const eb = ebFromState(view.state);
    if (!eb) return null;
    const mySeat = view.yourSeat;
    const myGroup =
      eb.groups && mySeat !== null
        ? eb.groups.solids === mySeat ? "solids" : "stripes"
        : null;
    return (
      <EightBallBoard
        state={view.state}
        playable={actions.playable && mySeat !== null && view.turnSeat === mySeat}
        isMyTurn={mySeat !== null && view.turnSeat === mySeat}
        myGroup={myGroup}
        onShoot={actions.playPool}
        pending={actions.poolPending}
        lastFoul={eb.lastFoul}
        ballInHand={eb.ballInHand}
        bihZone={eb.bih}
        isBreak={eb.isBreak}
        result={eb.result}
        yourSeat={mySeat}
        players={view.players}
        size={size}
      />
    );
  }

  return null;
}
