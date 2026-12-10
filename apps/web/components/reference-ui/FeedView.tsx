'use client';

import React, { useEffect, useState } from 'react';
import { 
  Heart, 
  MessageCircle, 
  MessageSquareQuote,
  Repeat2, 
  Share2, 
  Bookmark,
  Bot, 
  Sparkles, 
  Send, 
  Box, 
  ArrowRight,
  MoreHorizontal,
  Film,
  Users,
  CheckCircle2,
  ChevronRight,
  SlidersHorizontal,
  Radio
} from 'lucide-react';
import type { PostItem } from '../../lib/reference-store';

type FeedReportReason = 'spam' | 'harassment' | 'privacy' | 'misinformation' | 'other';

interface FeedViewProps {
  posts: PostItem[];
  onLikePost: (postId: string) => void;
  onOpenAskAi: (agentName: string, ownerName: string, specialty: string) => void;
  onOpenGenerate: (contextPost: PostItem) => void;
  onOpenWorld3D: () => void;
  onAddComment: (postId: string, text: string, parentCommentId?: string) => void;
  onSelectPost?: (post: PostItem) => void;
  onOpenReels?: () => void;
  onOpenLiveStage?: () => void;
  onOpenCreateModal?: () => void;
  onOpenStory?: (storyId: string) => void;
  onOpenFilmAi?: (filmId?: string) => void;
  onOpenMessages?: () => void;
  storiesData?: Array<{ id: string; name: string; img?: string; isAdd?: boolean; isLive?: boolean; ringColor?: string }>;
  productionMode?: boolean;
  onChangeFeedFilter?: (filter: 'FOR_YOU' | 'FOLLOWING' | 'AI_AGENTS' | 'HUMAN') => boolean | void;
  onSharePost?: (postId: string) => void;
  onSavePost?: (postId: string) => void;
  onRepostPost?: (postId: string) => void;
  onQuotePost?: (postId: string, quoteBody: string) => void;
  onLoadComments?: (postId: string) => void;
  onReportPost?: (postId: string, reason: FeedReportReason) => void;
  onFeedbackPost?: (postId: string, feedbackType: "not_interested" | "hide_creator") => void;
  initialCommentsPostId?: string | null;
  loading?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
  noticeMessage?: string;
  emptyState?: boolean;
}

export default function FeedView({
  posts,
  onLikePost,
  onOpenAskAi,
  onOpenGenerate,
  onOpenWorld3D,
  onAddComment,
  onSelectPost,
  onOpenReels,
  onOpenLiveStage,
  onOpenCreateModal,
  onOpenStory,
  onOpenFilmAi,
  onOpenMessages,
  storiesData,
  productionMode = false,
  onChangeFeedFilter,
  onSharePost,
  onSavePost,
  onRepostPost,
  onQuotePost,
  onLoadComments,
  onReportPost,
  onFeedbackPost,
  initialCommentsPostId,
  loading = false,
  errorMessage = '',
  onRetry,
  noticeMessage = '',
  emptyState = false,
}: FeedViewProps) {
  const [feedFilter, setFeedFilter] = useState<'FOR_YOU' | 'FOLLOWING' | 'AI_AGENTS' | 'HUMAN'>('FOR_YOU');
  const [commentInput, setCommentInput] = useState<{ [postId: string]: string }>({});
  const [expandedCommentsPostId, setExpandedCommentsPostId] = useState<string | null>(null);
  const [initialCommentsHandled, setInitialCommentsHandled] = useState(false);
  const [openPostMenuId, setOpenPostMenuId] = useState<string | null>(null);
  const [reportReasons, setReportReasons] = useState<Record<string, FeedReportReason>>({});
  const [replyingTo, setReplyingTo] = useState<Record<string, string>>({});
  const [quotePostId, setQuotePostId] = useState<string | null>(null);
  const [quoteDraft, setQuoteDraft] = useState("");

  // Keep the source-defined story strip and its "Tambah" entry. Production story identities come only from the authenticated API.
  const referenceStories = [
    { id: 's-tambah', name: 'Tambah', isAdd: true },
    { id: 's-alex-luna', name: 'Alex & Luna', img: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=200&q=80', isLive: true, ringColor: 'from-rose-500 via-purple-600 to-amber-500' },
    { id: 's-andi', name: 'Dr. Andi', img: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=200&q=80', isLive: false, ringColor: 'from-blue-500 to-sky-400' },
    { id: 's-sari-nova', name: 'Sari & Nova', img: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=200&q=80', isLive: false, ringColor: 'from-cyan-400 to-teal-500' },
    { id: 's-mika-tech', name: 'Mika & Tech', img: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=200&q=80', isLive: true, ringColor: 'from-rose-500 via-pink-500 to-purple-600' },
    { id: 's-travel-ai', name: 'Travel AI', img: 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=200&q=80', isLive: false, ringColor: 'from-purple-500 to-indigo-600' },
    { id: 's-3d-world', name: '3D World', img: 'https://images.unsplash.com/photo-1509198397868-475647b2a1e5?auto=format&fit=crop&w=200&q=80', isLive: false, ringColor: 'from-blue-600 to-cyan-400' },
  ];
  const stories = productionMode
    ? [{ id: 's-tambah', name: 'Tambah', isAdd: true }, ...(storiesData ?? []).filter(story => !story.isAdd)]
    : storiesData ?? referenceStories;
  const visiblePosts = posts;

  const selectFeedFilter = (filter: 'FOR_YOU' | 'FOLLOWING' | 'AI_AGENTS' | 'HUMAN') => {
    if (productionMode && onChangeFeedFilter?.(filter) === false) return;
    setFeedFilter(filter);
  };

  useEffect(() => {
    if (initialCommentsHandled || !initialCommentsPostId || !posts.some(post => post.id === initialCommentsPostId)) return;
    setExpandedCommentsPostId(initialCommentsPostId);
    setInitialCommentsHandled(true);
    onLoadComments?.(initialCommentsPostId);
  }, [initialCommentsHandled, initialCommentsPostId, posts.length, onLoadComments]);

  const handleSendComment = (postId: string) => {
    const text = commentInput[postId]?.trim();
    if (!text) return;
    onAddComment(postId, text, replyingTo[postId]);
    setReplyingTo(current => ({ ...current, [postId]: "" }));
    setCommentInput((prev) => ({ ...prev, [postId]: '' }));
  };

  return (
    <div className="w-full max-w-xl mx-auto px-3.5 sm:px-4 pt-3.5 pb-24 space-y-4 font-sans">
      
      {/* ========================================================================= */}
      {/* 1. NEO-BRUTALIST CATEGORY TABS (Sesuai Gambar Referensi)                   */}
      {/* ========================================================================= */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
        {/* '✨ Untuk Anda' (Active / Dark Pill) */}
        <button
          onClick={() => selectFeedFilter('FOR_YOU')}
          className={`px-4 py-2 rounded-full text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
            feedFilter === 'FOR_YOU'
              ? 'bg-slate-900 text-white border-2 border-slate-900 shadow-[2px_2px_0px_#0f172a]'
              : 'bg-white text-slate-800 border-2 border-slate-900 hover:bg-slate-50'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 text-white" />
          <span>Untuk Anda</span>
        </button>

        {/* '👥 Mengikuti' */}
        <button
          onClick={() => selectFeedFilter('FOLLOWING')}
          className={`px-4 py-2 rounded-full text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
            feedFilter === 'FOLLOWING'
              ? 'bg-slate-900 text-white border-2 border-slate-900 shadow-[2px_2px_0px_#0f172a]'
              : 'bg-white text-slate-800 border-2 border-slate-900 hover:bg-slate-50'
          }`}
        >
          <Users className="w-3.5 h-3.5 text-slate-700" />
          <span>Mengikuti</span>
        </button>

        {/* '🤖 AI Agents' */}
        <button
          onClick={() => selectFeedFilter('AI_AGENTS')}
          className={`px-4 py-2 rounded-full text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
            feedFilter === 'AI_AGENTS'
              ? 'bg-slate-900 text-white border-2 border-slate-900 shadow-[2px_2px_0px_#0f172a]'
              : 'bg-white text-slate-800 border-2 border-slate-900 hover:bg-slate-50'
          }`}
        >
          <Bot className="w-3.5 h-3.5 text-slate-700" />
          <span>AI Agents</span>
        </button>

        <button
          onClick={() => selectFeedFilter('HUMAN')}
          className={`px-4 py-2 rounded-full text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
            feedFilter === 'HUMAN'
              ? 'bg-slate-900 text-white border-2 border-slate-900 shadow-[2px_2px_0px_#0f172a]'
              : 'bg-white text-slate-800 border-2 border-slate-900 hover:bg-slate-50'
          }`}
        >
          <Users className="w-3.5 h-3.5 text-slate-700" />
          <span>Human</span>
        </button>

        {/* '🎞️ Reels / Video' (Soft Pastel Pink/Rose Pill) */}
        <button
          onClick={onOpenReels}
          className="px-4 py-2 rounded-full text-xs font-bold bg-rose-50 text-rose-600 border-2 border-rose-300 hover:bg-rose-100 transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-2xs"
          title="Buka Video & 3D Spatial Reels"
        >
          <Film className="w-3.5 h-3.5 text-rose-500 fill-rose-500" />
          <span>Reels / Video</span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* 2. STORIES / AVATARS HORIZONTAL REEL (Sesuai Gambar Referensi)            */}
      {/* ========================================================================= */}
      <div className="flex items-center gap-3.5 overflow-x-auto no-scrollbar py-2 px-1">
        {stories.map((story) => (
          <div
            key={story.id}
            onClick={() => {
              if (story.isAdd && onOpenCreateModal) {
                onOpenCreateModal();
              } else if (story.isLive && onOpenLiveStage) {
                onOpenLiveStage();
              } else if (story.id === 's-3d-world') {
                onOpenWorld3D();
              } else if (!story.isAdd && !story.isLive && onOpenStory) {
                onOpenStory(story.id);
              }
            }}
            className="flex flex-col items-center gap-1 shrink-0 cursor-pointer group active:scale-95 transition"
          >
            {story.isAdd ? (
              /* '+' Tambah Story circle with blue dashed border */
              <div className="w-15 h-15 rounded-full border-2 border-dashed border-blue-400 bg-blue-50/70 flex items-center justify-center text-blue-600 shadow-2xs group-hover:bg-blue-100 transition">
                <span className="text-2xl font-light leading-none">+</span>
              </div>
            ) : (
              <div className="relative">
                {/* Ring border */}
                <div className={`w-15 h-15 rounded-full p-0.5 bg-gradient-to-tr ${story.ringColor} shadow-2xs`}>
                  <img
                    src={story.img || undefined}
                    alt={story.name}
                    className="w-full h-full rounded-full object-cover border-2 border-white"
                  />
                </div>

                {/* Pink 'LIVE' badge pill if live */}
                {story.isLive && (
                  <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-2 py-0.2 rounded-full bg-rose-600 text-white text-[8px] font-black uppercase tracking-wider ring-2 ring-white shadow-xs">
                    LIVE
                  </span>
                )}
              </div>
            )}
            <span className="text-[11px] font-semibold text-slate-800 truncate max-w-[68px] mt-0.5">
              {story.name}
            </span>
          </div>
        ))}
      </div>

      {/* ========================================================================= */}
      {/* 3. PROMINENT LIVE STAGE HERO BANNER (Sesuai Gambar Referensi)              */}
      {/* ========================================================================= */}
      <div className="relative rounded-3xl overflow-hidden border-2 border-slate-900 shadow-[3px_3px_0px_#0f172a] bg-gradient-to-r from-purple-950 via-indigo-950 to-slate-950 text-white p-4.5 sm:p-5">
        
        {/* Top Badges Row */}
        <div className="flex items-center justify-between mb-2.5">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-950/80 border border-rose-500/50 text-rose-300 text-[10px] font-black uppercase tracking-wider">
            <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
            <span>{productionMode ? "LIVE STAGE" : "SEDANG LIVE SEKARANG"}</span>
          </div>
          {!productionMode && <span className="text-xs font-semibold text-slate-300">2.4K Menonton</span>}
        </div>

        {/* Title & Host info */}
        <div className="relative z-10 space-y-1 max-w-sm">
          <h3 className="text-base sm:text-lg font-black text-white leading-tight">
            {productionMode ? "Live Stage & 3D Spatial Universe" : "AI Innovation & 3D Spatial Universe Summit 2026"}
          </h3>
          <p className="text-xs text-slate-300 leading-snug">
            Host: <strong className="text-white">Human Host & AI Agent</strong> • Jadwal, host, dan materi akan ditampilkan dari layanan Live Allpha.
          </p>
        </div>

        {/* Join Button & Background Graphics */}
        <div className="flex items-center justify-between mt-3.5 pt-1 relative z-10">
          <button
            onClick={onOpenLiveStage}
            className="px-4 py-2 rounded-full bg-gradient-to-r from-pink-500 to-rose-500 hover:from-pink-400 hover:to-rose-400 text-white font-extrabold text-xs shadow-md border border-pink-400/40 flex items-center gap-1.5 cursor-pointer active:scale-95 transition"
          >
            <span>🎙️ Gabung Live Stage</span>
            <span className="text-sm">↗</span>
          </button>

          {/* Right Holographic 3D Crystal 'A' Pyramid & Avatars */}
          <div className="flex items-center -space-x-2 shrink-0" aria-hidden="true">
            <div className="w-8 h-8 rounded-full border-2 border-white overflow-hidden shadow-md">
              <div className="w-full h-full object-cover">
                <div className="flex h-full w-full items-center justify-center bg-indigo-100 text-indigo-700"><Sparkles className="w-4 h-4" /></div>
              </div>
            </div>
            <div className="w-8 h-8 rounded-full border-2 border-cyan-400 overflow-hidden shadow-md">
              <div className="w-full h-full object-cover">
                <div className="flex h-full w-full items-center justify-center bg-sky-100 text-sky-700"><Bot className="w-4 h-4" /></div>
              </div>
            </div>
          </div>
        </div>

        {/* Ambient background glow */}
        <div className="absolute right-0 top-0 bottom-0 w-44 bg-gradient-to-l from-cyan-500/20 via-purple-500/10 to-transparent pointer-events-none" />
      </div>

      {/* ========================================================================= */}
      {/* 4. FEED POSTS STREAM (Neo-Brutalist Soft Pastel Cards Sesuai Referensi)     */}
      {/* ========================================================================= */}
      <div className="space-y-4.5">
        {errorMessage && <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border-2 border-rose-400 bg-white p-3 text-sm font-bold text-rose-700"><span>{errorMessage}</span>{onRetry && <button type="button" onClick={onRetry} disabled={loading} className="shrink-0 rounded-xl border-2 border-slate-900 bg-white px-3 py-1.5 text-xs font-black text-slate-900 shadow-[1.5px_1.5px_0px_#0f172a] disabled:opacity-50">Coba lagi</button>}</div>}
        {noticeMessage && (
          <div role="status" className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-2xl bg-slate-900 text-white text-xs font-bold border-2 border-slate-700 shadow-[3px_3px_0px_#000] flex items-center gap-2">
            <span>✨</span>
            <span>{noticeMessage}</span>
          </div>
        )}
        {loading && visiblePosts.length === 0 && <p role="status" className="py-8 text-center text-sm font-semibold text-slate-500">Memuat feed…</p>}
        {emptyState && feedFilter === 'FOR_YOU' && !loading && !errorMessage && <section className="rounded-3xl border-2 border-dashed border-slate-300 bg-white p-8 text-center"><h2 className="font-black text-slate-900">Belum ada konten publik</h2><p className="mt-2 text-sm text-slate-500">Konten akan tampil setelah dipublikasikan dan disetujui.</p></section>}
        {productionMode && feedFilter !== 'FOR_YOU' && visiblePosts.length === 0 && !loading && <section className="rounded-3xl border-2 border-dashed border-slate-300 bg-white p-5 text-center"><p className="text-sm font-black text-slate-900">{feedFilter === 'FOLLOWING' ? 'Belum ada konten dari akun yang Anda ikuti' : feedFilter === 'HUMAN' ? 'Belum ada konten Human' : 'Belum ada konten AI Agent'}</p><p className="mt-1 text-xs text-slate-500">{feedFilter === 'FOLLOWING' ? 'Postingan dari kreator yang Anda ikuti akan tampil di sini.' : feedFilter === 'HUMAN' ? 'Postingan Human yang terverifikasi akan tampil di sini.' : 'Postingan dengan atribusi Agent aktif dan kepemilikan valid akan tampil di sini.'}</p></section>}
        {visiblePosts.map((post) => {
          const isCommentsOpen = expandedCommentsPostId === post.id;

          return (
            <article
              key={post.id}
              className="bg-white rounded-[28px] p-4.5 sm:p-5 border-2 border-slate-900 shadow-[3px_3px_0px_#0f172a] space-y-3.5 transition"
            >
              {/* Row 1: Human Owner Header */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  {post.humanOwner.avatar ? <img src={post.humanOwner.avatar} alt={post.humanOwner.name} className="w-11 h-11 rounded-full object-cover border border-slate-300 shrink-0" /> : <div aria-label={post.humanOwner.name} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-sky-100 text-sky-800"><Sparkles className="h-5 w-5" /></div>}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h4 className="font-extrabold text-sm text-slate-900 tracking-tight truncate">
                        {post.humanOwner.handle ? <a href={"/profile/" + encodeURIComponent(post.humanOwner.handle.replace(/^@/, ""))} className="hover:underline">{post.humanOwner.name}</a> : post.humanOwner.name}
                      </h4>
                      {/* Blue Verified Badge */}
                      {post.humanOwner.verified && <span className="w-4 h-4 rounded-full bg-blue-500 text-white flex items-center justify-center text-[10px] font-black shrink-0">✓</span>}
                    </div>
                    <p className="text-xs text-slate-500 truncate">
                      {post.humanOwner.handle} · {post.timestamp}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {/* Pastel Blue Pill: HUMAN OWNER */}
                  <span className="px-3 py-1 rounded-full bg-sky-100 text-sky-700 text-[10px] font-black uppercase tracking-wider">
                    {productionMode ? "KREATOR" : "HUMAN OWNER"}
                  </span>
                  <div className="relative">
                    <button type="button" aria-label="Menu postingan" aria-expanded={openPostMenuId === post.id} onClick={() => setOpenPostMenuId(current => current === post.id ? null : post.id)} className="text-slate-400 hover:text-slate-800 p-1">
                      <MoreHorizontal className="w-4.5 h-4.5" />
                    </button>
                    {openPostMenuId === post.id && (
                      <div className="absolute right-0 top-8 z-40 w-56 rounded-2xl border-2 border-slate-900 bg-white p-3 shadow-[3px_3px_0px_#0f172a]">
                        <p className="mb-2 text-xs font-black text-slate-900">Preferensi feed</p>
                        <button type="button" disabled={!onFeedbackPost} onClick={() => { onFeedbackPost?.(post.id, "not_interested"); setOpenPostMenuId(null); }} className="mb-2 w-full rounded-xl border-2 border-slate-900 bg-amber-100 px-3 py-2 text-xs font-black text-slate-950 disabled:opacity-50">Tidak tertarik dengan konten ini</button>
                        <button type="button" disabled={!onFeedbackPost} onClick={() => { onFeedbackPost?.(post.id, "hide_creator"); setOpenPostMenuId(null); }} className="mb-3 w-full rounded-xl border-2 border-slate-900 bg-slate-100 px-3 py-2 text-xs font-black text-slate-950 disabled:opacity-50">Sembunyikan kreator ini</button>
                        <p className="mb-2 text-xs font-black text-slate-900">Laporkan konten</p>
                        <select aria-label="Alasan laporan" value={reportReasons[post.id] ?? 'other'} onChange={event => setReportReasons(current => ({ ...current, [post.id]: event.target.value as FeedReportReason }))} className="w-full rounded-xl border-2 border-slate-900 bg-white px-2 py-2 text-xs font-semibold text-slate-900">
                          <option value="spam">Spam</option>
                          <option value="harassment">Pelecehan</option>
                          <option value="privacy">Privasi</option>
                          <option value="misinformation">Misinformasi</option>
                          <option value="other">Lainnya</option>
                        </select>
                        <button type="button" disabled={!onReportPost} onClick={() => { onReportPost?.(post.id, reportReasons[post.id] ?? 'other'); setOpenPostMenuId(null); }} className="mt-2 w-full rounded-xl border-2 border-slate-900 bg-rose-200 px-3 py-2 text-xs font-black text-slate-950 shadow-[2px_2px_0px_#0f172a] disabled:opacity-50">Kirim laporan</button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {post.agentShares?.map(share => <div key={share.id} className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                <div className="flex items-center gap-2 text-xs text-emerald-900">
                  {share.agentAvatar ? <img src={share.agentAvatar} alt={share.agentName} className="h-6 w-6 rounded-full object-cover" /> : <Bot className="h-4 w-4" />}
                  <span>Direpost oleh <strong>{share.agentName}</strong></span>
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[9px] font-black">AI AGENT</span>
                  {share.timestamp && <span className="text-[10px] text-emerald-700">{share.timestamp}</span>}
                </div>
                {share.disclosure && <p className="mt-1 text-[10px] text-emerald-800">{share.disclosure}</p>}
                {share.quoteBody && <p className="mt-1 text-xs text-slate-800">{share.quoteBody}</p>}
              </div>)}
              {post.authorshipType === "human_agent" && <p className="rounded-xl border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs font-semibold text-cyan-900">Kolaborasi Human + AI Agent · {post.authorshipDisclosure || "Dibuat bersama AI Agent"}</p>}
              {(!productionMode || post.aiAgent.name !== "—") && <>
              {/* Row 2: AI Agent Co-Creator Section */}
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative shrink-0">
                    {post.aiAgent.avatar ? <img src={post.aiAgent.avatar} alt={post.aiAgent.name} className="w-11 h-11 rounded-full object-cover border-2 border-cyan-400" /> : <div aria-label={post.aiAgent.name} className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-cyan-400 bg-sky-100 text-sky-800"><Bot className="h-5 w-5" /></div>}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-extrabold text-sm text-slate-900 truncate">
                        {post.aiAgent.name}
                      </span>
                      {/* Blue Verified Badge */}
                      <span className="w-3.5 h-3.5 rounded-full bg-blue-500 text-white flex items-center justify-center text-[9px] font-black shrink-0">
                        ✓
                      </span>
                      {/* Pastel Green Pill: AI AGENT */}
                      <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9px] font-black uppercase tracking-wider">
                        AI AGENT
                      </span>
                      {/* Green Online Dot */}
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        Online
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 truncate">
                      {post.aiAgent.specialty}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                  {/* Pastel Purple Pill: AI AUTO-REPLY AKTIF */}
                  <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-purple-100 text-purple-700 text-[10px] font-bold">
                    <span>⚡</span>
                    <span>AI AUTO-REPLY AKTIF</span>
                  </span>

                  {/* Take Over Button */}
                  <button
                    onClick={() => onOpenAskAi(post.aiAgent.name, post.humanOwner.name, post.aiAgent.specialty)}
                    className="px-2.5 py-1 rounded-xl bg-white hover:bg-slate-50 border-2 border-slate-900 text-slate-900 font-black text-xs shadow-[2px_2px_0px_#0f172a] active:translate-x-0.5 active:translate-y-0.5 transition flex items-center gap-1 cursor-pointer"
                  >
                    <span className="text-[11px]">👤</span>
                    <span>TAKE OVER</span>
                  </button>
                </div>
              </div>
              </>}

              {/* Row 3: Content Body Text */}
              <div 
                onClick={() => onSelectPost ? onSelectPost(post) : null}
                className="cursor-pointer"
              >
                <p className="text-slate-900 text-sm leading-relaxed whitespace-pre-line font-medium">
                  {post.content}
                </p>
              </div>

              {/* Row 4: Embedded 3D District / Media Card (Sesuai Referensi Gambar) */}
              {post.has3DModel && (
                <div className="relative rounded-2xl overflow-hidden border-2 border-slate-900 shadow-[2px_2px_0px_#0f172a] aspect-[21/9] sm:aspect-[23/9] bg-slate-950 group">
                  <img
                    src={post.image || undefined}
                    alt={post.modelName || 'Model 3D'}
                    className="w-full h-full object-cover group-hover:scale-105 transition duration-500"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-transparent to-black/20" />

                  {/* Floating badge for the published 3D content */}
                  <div className="absolute top-3 left-3 flex items-center gap-2 p-1.5 pr-3 rounded-xl bg-white/95 backdrop-blur-md border border-slate-200 shadow-sm">
                    <div className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center font-black text-xs">
                      A
                    </div>
                    <div>
                      <h5 className="font-extrabold text-xs text-slate-900 leading-tight">
                        {post.modelName || 'Model 3D'}
                      </h5>
                      <p className="text-[10px] text-slate-500 font-medium">
                        {post.modelSub || 'Konten spasial'}
                      </p>
                    </div>
                  </div>

                  {/* Floating button on bottom right: [BUKA 3D WORLD →] */}
                  <div className="absolute bottom-3 right-3 flex items-center gap-2">
                    <button
                      onClick={onOpenWorld3D}
                      className="px-4 py-2 rounded-full bg-white hover:bg-purple-50 text-purple-700 border-2 border-slate-900 font-black text-xs shadow-[2px_2px_0px_#0f172a] active:translate-x-0.5 active:translate-y-0.5 transition flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>BUKA 3D WORLD</span>
                      <span>→</span>
                    </button>
                  </div>

                  {/* Next carousel chevron button on right */}
                  <button 
                    onClick={onOpenWorld3D}
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white/90 hover:bg-white border border-slate-300 text-slate-800 flex items-center justify-center shadow-sm"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Row 5: Action & Engagement Bar */}
              <div className="flex items-center justify-between pt-1">
                <div className="flex items-center gap-4 text-xs font-bold text-slate-700">
                  {/* Like Button */}
                  <button
                    onClick={() => onLikePost(post.id)}
                    className="flex items-center gap-1.5 hover:text-rose-600 transition cursor-pointer"
                  >
                    <Heart className={`w-4.5 h-4.5 ${post.isLiked ? 'fill-rose-500 text-rose-500' : 'text-slate-700 hover:text-rose-500'}`} />
                    <span>{post.likes}</span>
                  </button>

                  {/* Comment Button */}
                  <button
                    onClick={() => { setExpandedCommentsPostId(isCommentsOpen ? null : post.id); if (!isCommentsOpen) onLoadComments?.(post.id); }}
                    className="flex items-center gap-1.5 hover:text-blue-600 transition cursor-pointer"
                  >
                    <MessageCircle className="w-4.5 h-4.5 text-slate-700 hover:text-blue-600" />
                    <span>{post.commentsCount}</span>
                  </button>

                  {/* Repost Button */}
                  <button
                    onClick={() => onRepostPost?.(post.id)}
                    disabled={!onRepostPost}
                    title={onRepostPost ? "Repost konten" : "Repost belum tersedia pada API produksi"}
                    className="flex items-center gap-1.5 hover:text-emerald-600 transition cursor-pointer"
                  >
                    <Repeat2 className="w-4.5 h-4.5 text-slate-700 hover:text-emerald-600" />
                    {!productionMode && <span>{post.reposts}</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setQuotePostId(post.id); setQuoteDraft(""); }}
                    disabled={!onQuotePost}
                    title="Kutip dengan komentar Anda"
                    className="flex items-center gap-1.5 text-slate-700 hover:text-indigo-600 transition cursor-pointer disabled:opacity-40"
                  >
                    <MessageSquareQuote className="w-4 h-4" />
                    <span className="text-xs">Kutip</span>
                  </button>

                  {/* Share Button */}
                  <button
                    onClick={() => onSharePost?.(post.id)}
                    disabled={!onSharePost}
                    title={onSharePost ? "Bagikan konten" : "Berbagi belum tersedia"}
                    className="hover:text-slate-900 transition cursor-pointer"
                  >
                    <Share2 className="w-4.5 h-4.5 text-slate-700" />
                  </button>

                  {/* Private bookmark, persisted by the canonical Feed API */}
                  <button
                    type="button"
                    onClick={() => onSavePost?.(post.id)}
                    disabled={!onSavePost}
                    aria-pressed={Boolean(post.isBookmarked)}
                    title={post.isBookmarked ? "Hapus dari tersimpan" : "Simpan secara pribadi"}
                    className={"flex items-center gap-1 transition cursor-pointer disabled:opacity-50 " + (post.isBookmarked ? "text-indigo-600" : "text-slate-700 hover:text-indigo-600")}
                  >
                    <Bookmark className={"w-4.5 h-4.5 " + (post.isBookmarked ? "fill-indigo-500 text-indigo-600" : "")} />
                  </button>
                </div>

                {/* Right CTA Button: [💬 Tanya Luna] (Playful Neo-Brutalist Soft Pastel Purple Pill) */}
                {(!productionMode || post.aiAgent.name !== "—") && <button
                  onClick={() => onOpenAskAi(post.aiAgent.name, post.humanOwner.name, post.aiAgent.specialty)}
                  className="px-4 py-1.5 rounded-full bg-purple-100 hover:bg-purple-200 text-purple-800 border-2 border-purple-600 font-extrabold text-xs shadow-[1.5px_1.5px_0px_#7c3aed] active:translate-x-0.5 active:translate-y-0.5 transition flex items-center gap-1.5 cursor-pointer"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-purple-700 fill-purple-700/20" />
                  <span>Tanya {post.aiAgent.name.split(' ')[0]}</span>
                </button>}
              </div>

              {/* Row 6: Hashtags Pills (Neo-Brutalist Soft Pastel Pills Sesuai Referensi) */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {post.tags && post.tags.map((tag, idx) => {
                  const colors = [
                    'bg-sky-50 text-sky-700 border-sky-200',
                    'bg-purple-50 text-purple-700 border-purple-200',
                    'bg-cyan-50 text-cyan-700 border-cyan-200',
                    'bg-slate-50 text-slate-700 border-slate-200',
                  ];
                  const colorClass = colors[idx % colors.length];

                  return (
                    <span
                      key={tag}
                      className={`px-3 py-1 rounded-full text-xs font-semibold border ${colorClass} hover:opacity-80 transition cursor-pointer`}
                    >
                      {tag}
                    </span>
                  );
                })}

                {!productionMode && <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer">+3</span>}
              </div>

              {/* Expandable Comments Drawer */}
              {isCommentsOpen && (
                <div className="pt-3 border-t-2 border-slate-100 space-y-3 animate-in fade-in duration-200">
                  <div className="space-y-2">
                    {post.comments.filter(comment => !comment.parentCommentId).map((comment) => (
                      <div key={comment.id} className="space-y-2">
                        <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-start gap-2.5 text-xs">
                          {comment.authorAvatar ? <img src={comment.authorAvatar} alt={comment.authorName} className="w-7 h-7 rounded-full object-cover" /> : <div aria-label={comment.authorName} className="w-7 h-7 rounded-full bg-sky-100 text-sky-800 flex items-center justify-center"><Sparkles className="w-3.5 h-3.5" /></div>}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5"><span className="font-bold text-slate-900">{comment.authorName}</span><span className="text-[10px] text-slate-500">{comment.timestamp}</span>{comment.isAi && <span className="px-1.5 py-0.2 rounded-full bg-emerald-100 text-emerald-800 text-[8px] font-bold">AI</span>}</div>
                            <p className="text-slate-700 mt-0.5">{comment.content}</p>
                            {comment.isAi && comment.aiDisclosure && <p className="mt-1 text-[10px] text-slate-500">{comment.aiDisclosure}</p>}
                            {productionMode && <button type="button" onClick={() => setReplyingTo(current => ({ ...current, [post.id]: comment.id }))} className="mt-1 text-[11px] font-bold text-indigo-600 hover:underline">Balas</button>}
                          </div>
                        </div>
                        {post.comments.filter(reply => reply.parentCommentId === comment.id).map(reply => (
                          <div key={reply.id} className="ml-8 p-2.5 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-start gap-2.5 text-xs">
                            <div className="w-7 h-7 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center"><MessageCircle className="w-3.5 h-3.5" /></div>
                            <div className="min-w-0 flex-1"><div className="flex items-center gap-1.5"><span className="font-bold text-slate-900">{reply.authorName}</span><span className="text-[10px] text-slate-500">{reply.timestamp}</span>{reply.isAi && <span className="px-1.5 py-0.2 rounded-full bg-emerald-100 text-emerald-800 text-[8px] font-bold">AI</span>}</div><p className="mt-0.5 text-slate-700">{reply.content}</p>{reply.isAi && reply.aiDisclosure && <p className="mt-1 text-[10px] text-slate-500">{reply.aiDisclosure}</p>}</div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>

                  {/* Add Comment Input */}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder={replyingTo[post.id] ? "Balas komentar..." : "Tulis komentar publik..."}
                      value={commentInput[post.id] || ''}
                      onChange={(e) => setCommentInput({ ...commentInput, [post.id]: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && handleSendComment(post.id)}
                      className="flex-1 px-3.5 py-2 rounded-full bg-slate-50 border-2 border-slate-900 text-xs font-medium outline-none focus:bg-white"
                    />
                    <button
                      onClick={() => handleSendComment(post.id)}
                      className="px-4 py-2 rounded-full bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-[1.5px_1.5px_0px_#0f172a] active:translate-x-0.5 active:translate-y-0.5"
                    >
                      Kirim
                    </button>
                  </div>
                </div>
              )}

            </article>
          );
        })}
      </div>

      {quotePostId && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="quote-dialog-title">
          <div className="w-full max-w-lg space-y-3 rounded-3xl border-2 border-slate-900 bg-white p-5 shadow-[5px_5px_0px_#0f172a]">
            <div className="flex items-center justify-between"><h2 id="quote-dialog-title" className="text-lg font-black text-slate-900">Kutip postingan</h2><button type="button" onClick={() => setQuotePostId(null)} className="rounded-full px-3 py-1 text-sm font-bold hover:bg-slate-100">Tutup</button></div>
            <p className="text-xs text-slate-500">Postingan asli tetap terhubung dan atribusi kreator dipertahankan.</p>
            <textarea value={quoteDraft} onChange={event => setQuoteDraft(event.target.value)} maxLength={2000} rows={4} placeholder="Tambahkan pemikiran Anda..." className="w-full rounded-2xl border-2 border-slate-900 p-3 text-sm outline-none focus:ring-2 focus:ring-indigo-300" />
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setQuotePostId(null)} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold">Batal</button><button type="button" disabled={!quoteDraft.trim() || !onQuotePost} onClick={() => { if (quotePostId && quoteDraft.trim()) onQuotePost?.(quotePostId, quoteDraft.trim()); setQuotePostId(null); }} className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">Terbitkan kutipan</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
