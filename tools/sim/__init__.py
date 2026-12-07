"""Deterministic hamster exercise-wheel simulator (all-day and nocturnal profiles)."""

from .aggregator import BIN_MS, DEBOUNCE_MS, IDLE_TIMEOUT_MS, BinRecord, PulseAggregator
from .golden import compute_expected_summaries
from .scenarios import SCENARIOS, SimulationConfig, SimulationResult, run_simulation

__all__ = [
    "BIN_MS",
    "DEBOUNCE_MS",
    "IDLE_TIMEOUT_MS",
    "BinRecord",
    "PulseAggregator",
    "SCENARIOS",
    "SimulationConfig",
    "SimulationResult",
    "compute_expected_summaries",
    "run_simulation",
]
