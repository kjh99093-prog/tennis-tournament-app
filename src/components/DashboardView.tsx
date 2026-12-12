import React, { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../i18n/LanguageContext';
import { TournamentCard } from './TournamentCard';
import { getVancouverToday } from '../utils/tournamentDate';
import {
  Search,
  SlidersHorizontal,
  MapPin,
  Zap,
  RefreshCw,
  Filter,
  Layers,
  Users,
  ChevronDown,
  X
} from 'lucide-react';

const extractRange = (value: string, label: 'UTR' | 'NTRP'): [number, number] | null => {
  const match = value.match(new RegExp(label + String.raw`\s*(\d+(?:\.\d+)?)(?:\s*[-–]\s*(\d+(?:\.\d+)?))?`, 'i'));
  if (!match) return null;
  const first = Number(match[1]);
  const second = match[2] ? Number(match[2]) : first;
  return [Math.min(first, second), Math.max(first, second)];
};

const scoreAgainstRange = (rating: number, range: [number, number]): number => {
  if (rating >= range[0] && rating <= range[1]) return 100;
  const gap = rating < range[0] ? range[0] - rating : rating - range[1];
  return Math.max(0, Math.round(100 - gap * 25));
};

const calculateProfileFit = (tournament: any, profile: any, category: string) => {
  const factors: { distanceFit: number; surfaceFit: number; ratingFit: number; categoryFit: number } = {
    distanceFit: 0, surfaceFit: 0, ratingFit: 0, categoryFit: 0
  };
  const weights = { distanceFit: 20, surfaceFit: 15, ratingFit: 25, categoryFit: 40 };
  const available: Array<keyof typeof factors> = [];
  const eventCategory = String(tournament.category || 'both').toLowerCase();
  const categoryEligible = eventCategory === 'both' || eventCategory === category;
  let ageEligible = true;

  if (categoryEligible) {
    factors.categoryFit = 100;
    available.push('categoryFit');
  }

  const profileAge = String(profile.ageGroup || '').toUpperCase().trim();
  const divisions = Array.isArray(tournament.ageDivisions)
    ? tournament.ageDivisions.map((value: string) => String(value).toUpperCase().trim())
    : [];
  if (profileAge && divisions.length) {
    const juniorAge = profileAge.match(/\bU\s*(\d{1,2})\b/);
    const eventJuniorAges = divisions.map((value: string) => value.match(/\bU\s*(\d{1,2})\b/)).filter(Boolean);
    const adultAge = profileAge.match(/\b(18|30|35|40|45|50|55|60|65|70|75|80)\s*\+/);
    const eventAdultAges = divisions.map((value: string) => value.match(/\b(18|30|35|40|45|50|55|60|65|70|75|80)\s*\+/)).filter(Boolean);
    const isOpen = /\bOPEN\b/.test(profileAge) || divisions.some((value: string) => /\bOPEN\b/.test(value));

    if (juniorAge && eventJuniorAges.length) {
      const playerLimit = Number(juniorAge[1]);
      ageEligible = eventJuniorAges.some((match: RegExpMatchArray | null) => match !== null && playerLimit <= Number(match[1]));
      factors.categoryFit = ageEligible ? 100 : 0;
      available.push('categoryFit');
    } else if (adultAge && eventAdultAges.length) {
      const playerAge = Number(adultAge[1]);
      ageEligible = eventAdultAges.some((match: RegExpMatchArray | null) => match !== null && playerAge >= Number(match[1]));
      factors.categoryFit = ageEligible ? 100 : 0;
      available.push('categoryFit');
    } else if (!isOpen && (juniorAge || adultAge) && (eventJuniorAges.length || eventAdultAges.length)) {
      ageEligible = false;
      factors.categoryFit = 0;
      available.push('categoryFit');
    }
  }

  const homeCity = String(profile.homeCity || '').trim().toLowerCase();
  const homeRegion = String(profile.homeProvinceState || '').trim().toLowerCase();
  const city = String(tournament.city || '').trim().toLowerCase();
  const region = String(tournament.stateProvince || tournament.province || tournament.state || '').trim().toLowerCase();
  const sameCountry = String(tournament.country || '').toLowerCase() === String(profile.homeCountry || '').toLowerCase();

  if (homeCity && city) {
    factors.distanceFit = city === homeCity ? 100
      : homeRegion && region && region === homeRegion ? 75
      : sameCountry ? 45 : 15;
    available.push('distanceFit');
  } else if (homeRegion && region) {
    factors.distanceFit = region === homeRegion ? 80 : sameCountry ? 45 : 15;
    available.push('distanceFit');
  } else if (sameCountry && profile.homeCountry) {
    factors.distanceFit = 55;
    available.push('distanceFit');
  }

  const preferredSurfaces = Array.isArray(profile.preferredSurfaces) ? profile.preferredSurfaces : [];
  if (tournament.surface && preferredSurfaces.length) {
    factors.surfaceFit = preferredSurfaces.some((surface: string) =>
      String(surface).toLowerCase() === String(tournament.surface).toLowerCase()
    ) ? 100 : 30;
    available.push('surfaceFit');
  }

  const eventText = [
    String(tournament.levelCategory || ''),
    String(tournament.tags || ''),
    String(tournament.title || '')
  ].join(' ');
  const profileUtr = Number.parseFloat(String(profile.utrRating || '').match(/\d+(?:\.\d+)?/)?.[0] || '');
  const profileNtrp = extractRange(String(profile.nationalRating || ''), 'NTRP');
  const eventUtr = extractRange(eventText, 'UTR');
  const eventNtrp = extractRange(eventText, 'NTRP');

  if (Number.isFinite(profileUtr) && eventUtr) {
    factors.ratingFit = scoreAgainstRange(profileUtr, eventUtr);
    available.push('ratingFit');
  } else if (profileNtrp && eventNtrp) {
    factors.ratingFit = scoreAgainstRange(profileNtrp[0], eventNtrp);
    available.push('ratingFit');
  }

  const totalWeight = available.reduce((sum, key) => sum + weights[key], 0);
  const fitScore = totalWeight
    ? Math.round(available.reduce((sum, key) => sum + factors[key] * weights[key], 0) / totalWeight)
    : 0;

  return {
    ...tournament,
    fitScore,
    fitFactors: factors,
    fitScoreAvailable: available.length > 0,
    profileEligible: categoryEligible && ageEligible
  };
};

export const DashboardView: React.FC = () => {
  const {
    tournaments,
    category,
    playerProfile,
    searchQuery,
    setSearchQuery,
    selectedCountry,
    setSelectedCountry,
    selectedSurface,
    setSelectedSurface,
    selectedAge,
    setSelectedAge,
    selectedLevel,
    setSelectedLevel,
    sortBy,
    setSortBy,
    openTournamentModal,
    setActiveTab
  } = useApp();
  const { t } = useLanguage();

  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [selectedProvince, setSelectedProvince] = useState('All');
  const [selectedCity, setSelectedCity] = useState('All');
  const regionOptions = [
    { value: 'BC', label: 'British Columbia (BC)', country: 'Canada' },
    { value: 'AB', label: 'Alberta (AB)', country: 'Canada' },
    { value: 'SK', label: 'Saskatchewan (SK)', country: 'Canada' },
    { value: 'MB', label: 'Manitoba (MB)', country: 'Canada' },
    { value: 'ON', label: 'Ontario (ON)', country: 'Canada' },
    { value: 'QC', label: 'Québec (QC)', country: 'Canada' },
    { value: 'NB', label: 'New Brunswick (NB)', country: 'Canada' },
    { value: 'NS', label: 'Nova Scotia (NS)', country: 'Canada' },
    { value: 'PE', label: 'Prince Edward Island (PE)', country: 'Canada' },
    { value: 'NL', label: 'Newfoundland and Labrador (NL)', country: 'Canada' },
    { value: 'YT', label: 'Yukon (YT)', country: 'Canada' },
    { value: 'NT', label: 'Northwest Territories (NT)', country: 'Canada' },
    { value: 'NU', label: 'Nunavut (NU)', country: 'Canada' },
    { value: 'WA', label: 'Washington (WA)', country: 'United States' },
    { value: 'OR', label: 'Oregon (OR)', country: 'United States' },
    { value: 'CA', label: 'California (CA)', country: 'United States' },
    { value: 'NY', label: 'New York (NY)', country: 'United States' }
  ];
  const cityOptionsByRegion: Record<string, string[]> = {
    BC: ['Vancouver', 'Richmond', 'Burnaby', 'Surrey', 'North Vancouver', 'West Vancouver', 'Victoria', 'Kelowna', 'Kamloops', 'Nanaimo', 'Abbotsford', 'Coquitlam', 'Langley', 'Prince George'],
    AB: ['Calgary', 'Edmonton', 'Red Deer', 'Lethbridge', 'Medicine Hat', 'St. Albert', 'Grande Prairie', 'Airdrie'],
    SK: ['Saskatoon', 'Regina', 'Prince Albert', 'Moose Jaw', 'Swift Current', 'Yorkton'],
    MB: ['Winnipeg', 'Brandon', 'Steinbach', 'Thompson', 'Portage la Prairie'],
    ON: ['Toronto', 'Ottawa', 'Mississauga', 'Brampton', 'Markham', 'Waterloo', 'Hamilton', 'London', 'Windsor', 'Kingston', 'Barrie', 'Guelph', 'Kitchener', 'Oshawa', 'Thunder Bay', 'Sudbury'],
    QC: ['Montréal', 'Québec City', 'Laval', 'Gatineau', 'Longueuil', 'Sherbrooke', 'Trois-Rivières', 'Saguenay', 'Lévis'],
    NB: ['Moncton', 'Saint John', 'Fredericton', 'Dieppe', 'Miramichi'],
    NS: ['Halifax', 'Dartmouth', 'Sydney', 'Truro', 'New Glasgow'],
    PE: ['Charlottetown', 'Summerside', 'Stratford', 'Cornwall'],
    NL: ["St. John's", 'Mount Pearl', 'Corner Brook', 'Conception Bay South', 'Grand Falls-Windsor'],
    YT: ['Whitehorse', 'Dawson City', 'Watson Lake'],
    NT: ['Yellowknife', 'Hay River', 'Inuvik', 'Fort Smith'],
    NU: ['Iqaluit', 'Rankin Inlet', 'Arviat', 'Cambridge Bay'],
    WA: ['Seattle', 'Bellevue', 'Tacoma', 'Bellingham', 'Spokane'],
    OR: ['Portland', 'Eugene', 'Salem'],
    CA: ['Los Angeles', 'San Diego', 'San Francisco', 'San Jose', 'Sacramento', 'Irvine'],
    NY: ['New York City', 'Albany', 'Buffalo', 'Rochester']
  };
  const normalizeRegion = (value: string) => {
    const v = String(value || '').trim().toLowerCase().replace(/\\./g, '');
    const aliases: Record<string, string> = {
      'british columbia': 'bc', bc: 'bc', alberta: 'ab', ab: 'ab',
      saskatchewan: 'sk', sk: 'sk', manitoba: 'mb', mb: 'mb',
      ontario: 'on', on: 'on', 'québec': 'qc', quebec: 'qc', qc: 'qc',
      'new brunswick': 'nb', nb: 'nb', 'nova scotia': 'ns', ns: 'ns',
      'prince edward island': 'pe', pei: 'pe', pe: 'pe',
      'newfoundland and labrador': 'nl', newfoundland: 'nl', labrador: 'nl', nl: 'nl',
      yukon: 'yt', yt: 'yt', 'northwest territories': 'nt', nwt: 'nt', nt: 'nt',
      nunavut: 'nu', nu: 'nu',
      washington: 'wa', wa: 'wa', oregon: 'or', or: 'or',
      california: 'ca', ca: 'ca', 'new york': 'ny', ny: 'ny'
    };
    return aliases[v] || v;
  };

  // Dynamic age options based on active category
  const ageOptions = useMemo(() => {
    if (category === 'junior') {
      return ['All', 'U12', 'U14', 'U16', 'U18'];
    }
    return ['All', 'Adult 18+', 'Adult 35+', 'Adult Open', 'Open'];
  }, [category]);

  // Dynamic level options based on active category
  const levelOptions = useMemo(() => {
    if (category === 'junior') {
      return [
        'All',
        'Tier 1 Selection',
        'Tier 2 Open',
        'USTA Level 4 (Championship)',
        'USTA Level 5',
        'Development Tier'
      ];
    }
    return [
      'All',
      'NTRP 3.5 - 4.0',
      'NTRP 4.0',
      'NTRP 4.5',
      'NTRP 4.0 - Open'
    ];
  }, [category]);

  const inferredCategory = useMemo(() => {
    const ageText = String(playerProfile.ageGroup || '').trim().toUpperCase();
    const juniorDivision = ageText.match(/\bU\s*(\d{1,2})\b/);
    const numericAge = ageText.match(/\b(\d{1,2})\b/);
    if (juniorDivision) return 'junior';
    if (/\b(ADULT|OPEN|SENIOR)\b/.test(ageText)) return 'adult';
    if (numericAge) return Number(numericAge[1]) >= 18 ? 'adult' : 'junior';
    return category;
  }, [playerProfile.ageGroup, category]);

  const scoredTournaments = useMemo(
    () => tournaments.map((tournament) => calculateProfileFit(tournament, playerProfile, inferredCategory)),
    [tournaments, playerProfile, inferredCategory]
  );

  const filteredTournaments = useMemo(() => {
    return scoredTournaments
      .filter((t) => {
        // Dashboard discovery shows only dated tournaments that are still upcoming or in progress.
        // Past events remain available in a user's saved history/notes, not the default discovery list.
        const today = getVancouverToday();
        if (!t.startDate || !t.endDate || t.endDate < today) return false;

        // A known entry deadline before today means the player can no longer register.
        // If the source has no deadline, keep the event visible because availability is unknown.
        const entryDeadline = String(t.entryDeadline || '').trim();
        if (entryDeadline && entryDeadline < today) return false;

        // Filter by Junior / Adult category
        if (category === 'junior' && t.category === 'adult') return false;
        if (category === 'adult' && t.category === 'junior') return false;

        // Filter by country
        if (selectedCountry === 'Canada' && t.country !== 'Canada') return false;
        if (selectedCountry === 'United States' && t.country !== 'United States') return false;

        // Filter by province/state and city.
        if (selectedProvince !== 'All' && normalizeRegion(t.stateProvince) !== normalizeRegion(selectedProvince)) return false;
        if (selectedCity !== 'All' && String(t.city || '').trim().toLowerCase() !== selectedCity.toLowerCase()) return false;

        // Filter by surface
        if (selectedSurface !== 'All' && !t.surface.toLowerCase().includes(selectedSurface.toLowerCase())) {
          return false;
        }

        // Filter by Age category
        if (selectedAge !== 'All') {
          const matchAgeCat = t.ageCategory?.toLowerCase() === selectedAge.toLowerCase();
          const matchDiv = (Array.isArray(t.ageDivisions) ? t.ageDivisions : []).some((d: string) => String(d).toLowerCase().includes(selectedAge.toLowerCase()));
          if (!matchAgeCat && !matchDiv) return false;
        }

        // Filter by Level category
        if (selectedLevel !== 'All') {
          const matchLevel = t.levelCategory?.toLowerCase().includes(selectedLevel.toLowerCase());
          const matchTitle = t.title.toLowerCase().includes(selectedLevel.toLowerCase());
          if (!matchLevel && !matchTitle) return false;
        }

        // Search query
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchTitle = t.title.toLowerCase().includes(q);
          const matchVenue = t.venueName.toLowerCase().includes(q);
          const matchCity = t.city.toLowerCase().includes(q);
          const matchDiv = (Array.isArray(t.ageDivisions) ? t.ageDivisions : []).some((d: string) => String(d).toLowerCase().includes(q));
          const matchSanction = t.sanctioningBody.toLowerCase().includes(q);
          const matchAge = t.ageCategory?.toLowerCase().includes(q);
          const matchLvl = t.levelCategory?.toLowerCase().includes(q);
          if (!matchTitle && !matchVenue && !matchCity && !matchDiv && !matchSanction && !matchAge && !matchLvl) {
            return false;
          }
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'fit') return b.fitScore - a.fitScore;
        if (sortBy === 'date') return new Date(a.startDate).getTime() - new Date(b.startDate).getTime();
        if (sortBy === 'deadline') return new Date(a.entryDeadline).getTime() - new Date(b.entryDeadline).getTime();
        if (sortBy === 'distance') return a.distanceKm - b.distanceKm;
        return 0;
      });
  }, [scoredTournaments, category, selectedCountry, selectedProvince, selectedCity, selectedSurface, selectedAge, selectedLevel, searchQuery, sortBy]);

  const recommendedTournament = useMemo(() => {
    const today = getVancouverToday();
    return scoredTournaments
      // Recommendations must have confirmed event dates and cannot have a passed entry deadline.
      .filter((t: any) =>
        t.profileEligible &&
        t.fitScoreAvailable &&
        Boolean(t.startDate && t.endDate) &&
        // Recommendations are for tournaments that have not started yet.
        // In-progress events remain discoverable in the tournament list, but are not "upcoming" recommendations.
        t.startDate > today &&
        // If a source provides a deadline, it must still be open.
        // Missing deadlines are unknown, not automatically closed; exclude only events
        // whose source explicitly says registration is closed.
        (!String(t.entryDeadline || '').trim() || String(t.entryDeadline).trim() >= today) &&
        !/registration\\s+closed|entries\\s+closed|closed\\s+for\\s+registration/i.test(String(t.title || '')) &&
        t.endDate >= t.startDate
      )
      .filter((t: any) => inferredCategory === 'junior' ? t.category !== 'adult' : t.category !== 'junior')
      .sort((a: any, b: any) => b.fitScore - a.fitScore || String(a.startDate || '9999').localeCompare(String(b.startDate || '9999')))[0];
  }, [scoredTournaments, inferredCategory]);

  const profileName = String(playerProfile.name || '').trim();
  const showWelcome = Boolean(profileName && !( ['leo zhang', 'your name', ''] as string[]).includes(profileName.toLowerCase()));

  const handleResetFilters = () => {
    setSearchQuery('');
    setSelectedCountry('All');
    setSelectedProvince('All');
    setSelectedCity('All');
    setSelectedSurface('All');
    setSelectedAge('All');
    setSelectedLevel('All');
  };

  const activeFilterCount =
    (selectedCountry !== 'All' ? 1 : 0) +
    (selectedProvince !== 'All' ? 1 : 0) +
    (selectedCity !== 'All' ? 1 : 0) +
    (selectedSurface !== 'All' ? 1 : 0) +
    (selectedAge !== 'All' ? 1 : 0) +
    (selectedLevel !== 'All' ? 1 : 0);

  return (
    <div className="space-y-4 pb-20">
      <section className="space-y-4">
        {showWelcome && (
          <div className="px-1 pt-1">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#D5FA63]">AURA TENNIS</p>
            <h1 className="mt-1 text-2xl sm:text-3xl font-extrabold tracking-tight text-[#F3F5F0]">{t('welcome_player', { name: profileName })}</h1>
            <p className="mt-1 text-sm text-[#B7C4BE]">{t('welcome_subtitle')}</p>
          </div>
        )}
        {recommendedTournament ? (
          <div className="best-fit-panel rounded-2xl p-3.5 sm:p-4 shadow-lg">
            <div className="best-fit-heading mb-3 flex items-center gap-2 pb-3">
              <span className="best-fit-icon flex h-9 w-9 items-center justify-center rounded-xl">✦</span>
              <div>
                <p className="best-fit-eyebrow text-[11px] uppercase tracking-[0.14em] font-extrabold">BEST FIT FOR YOU</p>
                <p className="best-fit-subtitle mt-0.5 text-xs">Recommended tournament</p>
              </div>
            </div>
            <button type="button" onClick={() => openTournamentModal(recommendedTournament)} className="best-fit-event w-full text-left rounded-xl p-4 transition-colors">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="best-fit-title text-base sm:text-lg font-extrabold leading-snug">{recommendedTournament.title}</h2>
                  <p className="best-fit-meta mt-1.5 text-sm">{[recommendedTournament.city, recommendedTournament.stateProvince].filter(Boolean).join(', ')}</p>
                  <p className="best-fit-date mt-2 text-xs">{t('tournament_dates')}: {recommendedTournament.startDate} ~ {recommendedTournament.endDate}</p>
                </div>
                <div className="shrink-0 rounded-xl border border-[#D5FA63]/40 bg-[#D5FA63] px-3 py-2 text-center text-[#151F24]">
                  <span className="block text-2xl font-black">{recommendedTournament.fitScore}%</span>
                  <span className="text-[10px] font-extrabold uppercase">{t('fit_score')}</span>
                </div>
              </div>
              <p className="best-fit-link mt-3 text-xs font-bold">{t('view_details')} →</p>
            </button>
          </div>
        ) : (
          <div className="best-fit-panel rounded-2xl p-4 sm:p-5">
            <div className="best-fit-heading flex items-center gap-2">
              <span className="best-fit-icon flex h-9 w-9 items-center justify-center rounded-xl">✦</span>
              <div>
                <p className="best-fit-eyebrow text-[11px] uppercase tracking-[0.14em] font-extrabold">RECOMMENDATIONS</p>
                <p className="best-fit-subtitle mt-0.5 text-xs">{t('no_recommendation_subtitle')}</p>
              </div>
            </div>
            <p className="mt-3 text-sm text-[#F3F5F0]">{t('no_recommendation_message')}</p>
            <button type="button" onClick={() => setActiveTab('profile')} className="mt-3 rounded-xl bg-[#D5FA63] px-4 py-2.5 text-sm font-bold text-[#151F24] hover:brightness-95 transition">
              {t('check_profile_settings')}
            </button>
          </div>
        )}
      </section>

      {/* Clear visual break between the recommendation and tournament discovery tools */}
      {recommendedTournament && (
        <div aria-hidden="true" className="my-2 border-t border-[#354740]" />
      )}

      {/* Search first, followed by optional filters */}

      {/* Search and quick filters are grouped as their own section */}
      <section className="rounded-2xl bg-[#192623] p-3.5 space-y-3.5">
      <div className="flex items-center justify-between px-0.5">
        <h2 className="text-sm font-bold text-[#F3F5F0]">Find tournaments</h2>
        <span className="text-[11px] font-medium text-[#AAB9B3]">Search & filters</span>
      </div>
      {/* Unified Search Bar & Quick Filter Button */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#AAB9B3]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('search_placeholder')}
            className="w-full bg-[#20352F] focus:ring-1 focus:ring-[#D5FA63] rounded-xl pl-9 pr-8 py-2 text-xs md:text-sm text-[#F3F5F0] placeholder-[#AAB9B3]/60 outline-hidden transition-all"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#AAB9B3] hover:text-[#F3F5F0]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Filter Toggle Button with Badge Count */}
        <button
          type="button"
          onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
          className={`px-3 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 shrink-0 ${
            showAdvancedFilters || activeFilterCount > 0
              ? 'bg-[#D5FA63] text-[#151F24] shadow-xs'
              : 'bg-[#20352F] text-[#AAB9B3] hover:text-[#F3F5F0]'
          }`}
        >
          <Filter className="w-3.5 h-3.5" />
          <span>{t('filters_label')}</span>
          {activeFilterCount > 0 && (
            <span className="w-4 h-4 rounded-full bg-[#151F24] text-[#D5FA63] text-[10px] font-black flex items-center justify-center">
              {activeFilterCount}
            </span>
          )}
        </button>
      </div>

      {/* Horizontal Fast-Access Region Chips */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
        <button
          type="button"
          onClick={() => { setSelectedCountry('All'); setSelectedProvince('All'); setSelectedCity('All'); }}
          className={`px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all border ${
            selectedCountry === 'All'
              ? 'bg-[#D5FA63] text-[#151F24]'
              : 'bg-[#20352F] text-[#AAB9B3] hover:text-[#F3F5F0]'
          }`}
        >
          {t('filter_all_regions')}
        </button>
        <button
          type="button"
          onClick={() => { setSelectedCountry('Canada'); setSelectedProvince('All'); setSelectedCity('All'); }}
          className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all border flex items-center gap-1 ${
            selectedCountry === 'Canada'
              ? 'bg-[#D5FA63] text-[#151F24]'
              : 'bg-[#20352F] text-[#AAB9B3] hover:text-[#F3F5F0] border-[#354740]'
          }`}
        >
          <span>🇨🇦</span>
          <span>{t('filter_canada_only')}</span>
        </button>
        <button
          type="button"
          onClick={() => { setSelectedCountry('United States'); setSelectedProvince('All'); setSelectedCity('All'); }}
          className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all border flex items-center gap-1 ${
            selectedCountry === 'United States'
              ? 'bg-[#D5FA63] text-[#151F24] border-[#D5FA63]'
              : 'bg-[#20352F] text-[#AAB9B3] hover:text-[#F3F5F0] border-[#354740]'
          }`}
        >
          <span>🇺🇸</span>
          <span>{t('filter_usa_only')}</span>
        </button>

        {/* Quick Age Chip dropdown */}
        <select
          value={selectedAge}
          onChange={(e) => setSelectedAge(e.target.value)}
          className={`text-xs font-semibold px-2 py-1 rounded-lg border outline-hidden cursor-pointer whitespace-nowrap ${
            selectedAge !== 'All'
              ? 'bg-[#D5FA63] text-[#151F24] border-[#D5FA63]'
              : 'bg-[#20352F] text-[#AAB9B3]'
          }`}
          aria-label={t('filter_age')}
        >
          <option value="All">{t('filter_age')}: {t('filter_all_ages')}</option>
          {ageOptions.filter((a) => a !== 'All').map((age) => (
            <option key={age} value={age}>
              {t('badge_age')}: {age}
            </option>
          ))}
        </select>

        {/* Quick Level Chip dropdown */}
        <select
          value={selectedLevel}
          onChange={(e) => setSelectedLevel(e.target.value)}
          className={`text-xs font-semibold px-2 py-1 rounded-lg border outline-hidden cursor-pointer whitespace-nowrap ${
            selectedLevel !== 'All'
              ? 'bg-[#D5FA63] text-[#151F24] border-[#D5FA63]'
              : 'bg-[#20352F] text-[#AAB9B3] border-[#354740]'
          }`}
          aria-label={t('filter_level')}
        >
          <option value="All">{t('filter_level')}: {t('filter_all_levels')}</option>
          {levelOptions.filter((l) => l !== 'All').map((lvl) => (
            <option key={lvl} value={lvl}>
              {t('badge_level')}: {lvl}
            </option>
          ))}
        </select>
      </div>

      {/* Always-visible region filters on their own row (mobile-friendly) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
        <label className="min-w-0 space-y-1">
          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#AAB9B3]">Province / State</span>
          <select
            value={selectedProvince}
            onChange={(e) => {
              const value = e.target.value;
              setSelectedProvince(value);
              setSelectedCity('All');
              const region = regionOptions.find((item) => item.value === value);
              if (value === 'All') setSelectedCountry('All');
              else if (region) setSelectedCountry(region.country as 'Canada' | 'United States');
            }}
            className={`w-full min-w-0 rounded-xl border px-3 py-2 text-sm font-semibold outline-hidden ${selectedProvince !== 'All' ? 'bg-[#D5FA63] text-[#151F24] border-[#D5FA63]' : 'bg-[#20352F] text-[#F3F5F0] border-[#354740]'}`}
            aria-label="Province or state"
          >
            <option value="All">All provinces / states</option>
            {regionOptions.filter((region) => selectedCountry === 'All' || region.country === selectedCountry).map((region) => (
              <option key={region.value} value={region.value}>{region.label}</option>
            ))}
          </select>
        </label>
        <label className="min-w-0 space-y-1">
          <span className="block text-[10px] font-bold uppercase tracking-wider text-[#AAB9B3]">City</span>
          <select
            value={selectedCity}
            onChange={(e) => setSelectedCity(e.target.value)}
            disabled={selectedProvince === 'All'}
            className={`w-full min-w-0 rounded-xl border px-3 py-2 text-sm font-semibold outline-hidden disabled:opacity-60 ${selectedCity !== 'All' ? 'bg-[#D5FA63] text-[#151F24] border-[#D5FA63]' : 'bg-[#20352F] text-[#F3F5F0] border-[#354740]'}`}
            aria-label="City"
          >
            <option value="All">All cities</option>
            {(cityOptionsByRegion[selectedProvince] || []).map((city) => (
              <option key={city} value={city}>{city}</option>
            ))}
          </select>
        </label>
      </div>

      {/* Expandable Advanced Filter Panel on Mobile */}
      {showAdvancedFilters && (
        <div className="bg-[#20352F] p-3.5 rounded-2xl border border-[#354740] space-y-3 animate-in fade-in slide-in-from-top-2 duration-150 shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#F3F5F0] flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#D5FA63]" />
              <span>{t('refine_filters')}</span>
            </span>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="text-xs font-semibold text-[#D5FA63] hover:underline flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{t('reset_filters')}</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {/* Age Filter */}
            <div className="space-y-1 min-w-0">
              <label className="text-[10px] uppercase font-bold text-[#AAB9B3] tracking-wider block truncate">
                {t('filter_age')}
              </label>
              <select
                value={selectedAge}
                onChange={(e) => setSelectedAge(e.target.value)}
                className="w-full max-w-full bg-[#151F24] border border-[#354740] rounded-lg px-2.5 py-1.5 text-xs text-[#F3F5F0] font-semibold outline-hidden truncate"
              >
                <option value="All">{t('filter_all_ages')}</option>
                {ageOptions.filter((a) => a !== 'All').map((age) => (
                  <option key={age} value={age}>
                    {age}
                  </option>
                ))}
              </select>
            </div>

            {/* Level Filter */}
            <div className="space-y-1 min-w-0">
              <label className="text-[10px] uppercase font-bold text-[#AAB9B3] tracking-wider block truncate">
                {t('filter_level')}
              </label>
              <select
                value={selectedLevel}
                onChange={(e) => setSelectedLevel(e.target.value)}
                className="w-full max-w-full bg-[#151F24] border border-[#354740] rounded-lg px-2.5 py-1.5 text-xs text-[#F3F5F0] font-semibold outline-hidden truncate"
              >
                <option value="All">{t('filter_all_levels')}</option>
                {levelOptions.filter((l) => l !== 'All').map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>

            {/* Surface Filter */}
            <div className="space-y-1 min-w-0">
              <label className="text-[10px] uppercase font-bold text-[#AAB9B3] tracking-wider block truncate">
                {t('filter_surface')}
              </label>
              <select
                value={selectedSurface}
                onChange={(e) => setSelectedSurface(e.target.value)}
                className="w-full max-w-full bg-[#151F24] border border-[#354740] rounded-lg px-2.5 py-1.5 text-xs text-[#F3F5F0] font-semibold outline-hidden truncate"
              >
                <option value="All">{t('filter_all_surfaces')}</option>
                <option value="Indoor Hard">Indoor Hard</option>
                <option value="Hard">Hard</option>
                <option value="Clay">Clay</option>
              </select>
            </div>

            {/* Sort Filter */}
            <div className="space-y-1 min-w-0">
              <label className="text-[10px] uppercase font-bold text-[#AAB9B3] tracking-wider block truncate">
                {t('sort_by')}
              </label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="w-full max-w-full bg-[#151F24] border border-[#354740] rounded-lg px-2.5 py-1.5 text-xs text-[#F3F5F0] font-semibold outline-hidden truncate"
              >
                <option value="fit">{t('sort_fit')}</option>
                <option value="date">{t('sort_date')}</option>
                <option value="deadline">{t('sort_deadline')}</option>
                <option value="distance">{t('sort_distance')}</option>
              </select>
            </div>
          </div>
        </div>
      )}

      </section>

      {/* Results Header */}
      <div className="flex items-center justify-between text-xs text-[#AAB9B3] px-1 pt-0.5">
        <span className="font-semibold text-[#F3F5F0]">
          {t('showing_tournaments', { count: filteredTournaments.length })}
        </span>
        {(searchQuery || activeFilterCount > 0) && (
          <button
            type="button"
            onClick={handleResetFilters}
            className="text-[#D5FA63] hover:underline flex items-center gap-1 font-semibold"
          >
            <RefreshCw className="w-3 h-3" />
            <span>{t('reset_filters')}</span>
          </button>
        )}
      </div>

      {/* Tournaments Grid */}
      {filteredTournaments.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {filteredTournaments.map((tournament) => (
            <TournamentCard key={tournament.id} tournament={tournament} />
          ))}
        </div>
      ) : (
        <div className="bg-[#20352F] border border-[#354740] rounded-2xl p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-[#F3F5F0]">
            {t('no_tournaments_found')}
          </p>
          <button
            type="button"
            onClick={handleResetFilters}
            className="px-4 py-2 rounded-xl bg-[#D5FA63] text-[#151F24] text-xs font-bold transition-all shadow-sm"
          >
            {t('reset_filters')}
          </button>
        </div>
      )}
    </div>
  );
};
