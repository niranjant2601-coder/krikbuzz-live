import type { TeamInfo } from '@krikbuzz/shared';

export interface SeedPlayer {
  playerId: string;
  teamId: string;
  name: string;
  role: 'batter' | 'bowler' | 'allrounder' | 'keeper';
}

export const DEMO_TEAMS: [TeamInfo, TeamInfo] = [
  {
    id: 'ind-blazers',
    name: 'Mumbai Strikers',
    shortName: 'MST',
    primaryColor: '#0284c7',
    accentColor: '#38bdf8'
  },
  {
    id: 'blr-titans',
    name: 'Bengaluru Pace',
    shortName: 'BGP',
    primaryColor: '#10b981',
    accentColor: '#34d399'
  }
];

export const DEMO_PLAYERS: Record<string, SeedPlayer[]> = {
  'ind-blazers': [
    { playerId: 'mst-1', teamId: 'ind-blazers', name: 'Aarav Sharma', role: 'batter' },
    { playerId: 'mst-2', teamId: 'ind-blazers', name: 'Rohan Deshmukh', role: 'keeper' },
    { playerId: 'mst-3', teamId: 'ind-blazers', name: 'Kabir Nair', role: 'batter' },
    { playerId: 'mst-4', teamId: 'ind-blazers', name: 'Vikram Joshi', role: 'allrounder' },
    { playerId: 'mst-5', teamId: 'ind-blazers', name: 'Siddharth Rao', role: 'batter' },
    { playerId: 'mst-6', teamId: 'ind-blazers', name: 'Arjun Kulkarni', role: 'allrounder' },
    { playerId: 'mst-7', teamId: 'ind-blazers', name: 'Dev Patel', role: 'bowler' },
    { playerId: 'mst-8', teamId: 'ind-blazers', name: 'Karan Mehta', role: 'bowler' },
    { playerId: 'mst-9', teamId: 'ind-blazers', name: 'Nikhil Verma', role: 'bowler' },
    { playerId: 'mst-10', teamId: 'ind-blazers', name: 'Pranav Iyer', role: 'bowler' },
    { playerId: 'mst-11', teamId: 'ind-blazers', name: 'Tushar Sawant', role: 'bowler' }
  ],
  'blr-titans': [
    { playerId: 'bgp-1', teamId: 'blr-titans', name: 'Ritesh Gowda', role: 'batter' },
    { playerId: 'bgp-2', teamId: 'blr-titans', name: 'Ananya Krishna', role: 'keeper' },
    { playerId: 'bgp-3', teamId: 'blr-titans', name: 'Harshvardhan Reddy', role: 'batter' },
    { playerId: 'bgp-4', teamId: 'blr-titans', name: 'Karthik Shetty', role: 'allrounder' },
    { playerId: 'bgp-5', teamId: 'blr-titans', name: 'Manish Hegde', role: 'batter' },
    { playerId: 'bgp-6', teamId: 'blr-titans', name: 'Varun Bhat', role: 'allrounder' },
    { playerId: 'bgp-7', teamId: 'blr-titans', name: 'Surya Kumar', role: 'bowler' },
    { playerId: 'bgp-8', teamId: 'blr-titans', name: 'Deepak Chavan', role: 'bowler' },
    { playerId: 'bgp-9', teamId: 'blr-titans', name: 'Yashwant Rao', role: 'bowler' },
    { playerId: 'bgp-10', teamId: 'blr-titans', name: 'Gaurav Menon', role: 'bowler' },
    { playerId: 'bgp-11', teamId: 'blr-titans', name: 'Aditya Prabhu', role: 'bowler' }
  ]
};

export function getTeamPlayers(teamId: string): SeedPlayer[] {
  return DEMO_PLAYERS[teamId] ?? [];
}

export function getTeamBowlers(teamId: string): SeedPlayer[] {
  const players = getTeamPlayers(teamId);
  const bowlers = players.filter((p) => p.role === 'bowler' || p.role === 'allrounder');
  return bowlers.length > 0 ? bowlers : players.slice(-4);
}
