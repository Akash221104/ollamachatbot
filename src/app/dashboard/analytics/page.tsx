'use client';

import { useState, useEffect } from 'react';

interface Configuration {
  id: number;
  name: string;
  embedding_model: string;
  llm_model: string;
  chunking_strategy: string;
  chunk_target_tokens: number;
  chunk_overlap: string;
  top_k: number;
  is_active: boolean;
}

interface QueryLog {
  id: number;
  user_query: string;
  bot_response: string;
  selected_model: string;
  embedding_model: string;
  chunking_strategy: string;
  top_k: number;
  retrieved_chunks: any[];
  total_latency_ms: number;
  relevance_score?: number;
  accuracy_score?: number;
  completeness_score?: number;
  hallucination_score?: number;
  context_quality_score?: number;
  overall_rating?: number;
  feedback_notes?: string;
  created_at: string;
}

export default function AnalyticsPage() {
  const [activeTab, setActiveTab] = useState<'summary' | 'configs' | 'debugger' | 'abtest' | 'logs'>('summary');
  const [loading, setLoading] = useState(true);
  const [analyticsData, setAnalyticsData] = useState<any>(null);

  // Experiment configurations state
  const [newConfig, setNewConfig] = useState({
    name: '',
    embedding_model: 'bge-m3',
    llm_model: 'qwen3:14b',
    chunking_strategy: 'semantic_size_aware',
    chunk_target_tokens: 450,
    chunk_overlap: 'sentence',
    top_k: 5,
  });

  // Live debugger state
  const [debugQuery, setDebugQuery] = useState('');
  const [debugLoading, setDebugLoading] = useState(false);
  const [debugResult, setDebugResult] = useState<any>(null);

  // A/B testing state
  const [abQuery, setAbQuery] = useState('');
  const [abLoading, setAbLoading] = useState(false);
  const [abResult, setAbResult] = useState<any>(null);
  const [configAId, setConfigAId] = useState<number>(0);
  const [configBId, setConfigBId] = useState<number>(0);

  // Feedback grading modal state
  const [selectedLog, setSelectedLog] = useState<QueryLog | null>(null);
  const [feedbackScores, setFeedbackScores] = useState({
    relevance_score: 5,
    accuracy_score: 5,
    completeness_score: 5,
    hallucination_score: 5,
    context_quality_score: 5,
    overall_rating: 5,
    feedback_notes: '',
  });

  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const showToast = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchAnalytics = async () => {
    try {
      const res = await fetch('/api/admin/analytics');
      if (res.ok) {
        const data = await res.json();
        setAnalyticsData(data);
        if (data.configurations && data.configurations.length > 0) {
          const active = data.configurations.find((c: any) => c.is_active);
          setConfigAId(active?.id || data.configurations[0].id);
          setConfigBId(data.configurations[1]?.id || data.configurations[0].id);
        }
      } else {
        showToast('error', 'Failed to fetch analytics metrics.');
      }
    } catch (err) {
      showToast('error', 'Network error loading analytics data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAnalytics();
  }, []);

  const handleToggleConfig = async (configId: number) => {
    try {
      const res = await fetch('/api/admin/analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle_active', configId }),
      });
      if (res.ok) {
        showToast('success', 'Active pipeline configuration updated successfully.');
        fetchAnalytics();
      } else {
        const err = await res.json();
        showToast('error', err.error || 'Failed to update active configuration.');
      }
    } catch (_) {
      showToast('error', 'Network error updating active configuration.');
    }
  };

  const handleCreateConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newConfig.name.trim()) {
      showToast('error', 'Please enter a name for the experiment configuration.');
      return;
    }
    try {
      const res = await fetch('/api/admin/analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', ...newConfig }),
      });
      if (res.ok) {
        showToast('success', 'AI Configuration template created successfully.');
        setNewConfig({
          name: '',
          embedding_model: 'bge-m3',
          llm_model: 'qwen3:14b',
          chunking_strategy: 'semantic_size_aware',
          chunk_target_tokens: 450,
          chunk_overlap: 'sentence',
          top_k: 5,
        });
        fetchAnalytics();
      } else {
        const err = await res.json();
        showToast('error', err.error || 'Failed to create configuration.');
      }
    } catch (_) {
      showToast('error', 'Network error creating configuration.');
    }
  };

  const handleDeleteConfig = async (configId: number) => {
    if (!confirm('Are you sure you want to delete this configuration template?')) return;
    try {
      const res = await fetch('/api/admin/analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', configId }),
      });
      if (res.ok) {
        showToast('success', 'Configuration template deleted.');
        fetchAnalytics();
      } else {
        const err = await res.json();
        showToast('error', err.error || 'Failed to delete configuration.');
      }
    } catch (_) {
      showToast('error', 'Network error.');
    }
  };

  const handleRunDebugger = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!debugQuery.trim()) return;
    setDebugLoading(true);
    setDebugResult(null);
    try {
      const activeConf = analyticsData?.configurations?.find((c: any) => c.is_active);
      const res = await fetch('/api/admin/analytics/ab-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          queryText: debugQuery,
          configA: activeConf || { embedding_model: 'bge-m3', llm_model: 'qwen3:14b', top_k: 5 },
          configB: activeConf || { embedding_model: 'bge-m3', llm_model: 'qwen3:14b', top_k: 5 },
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setDebugResult(data.resultA);
      } else {
        showToast('error', 'Debugger pipeline execution failed.');
      }
    } catch (_) {
      showToast('error', 'Network error running debugger.');
    } finally {
      setDebugLoading(false);
    }
  };

  const handleRunAbTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!abQuery.trim()) return;
    setAbLoading(true);
    setAbResult(null);
    try {
      const confA = analyticsData?.configurations?.find((c: any) => c.id === configAId);
      const confB = analyticsData?.configurations?.find((c: any) => c.id === configBId);

      const res = await fetch('/api/admin/analytics/ab-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          queryText: abQuery,
          configA: confA,
          configB: confB,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setAbResult(data);
      } else {
        showToast('error', 'A/B test execution failed.');
      }
    } catch (_) {
      showToast('error', 'Network error running A/B evaluation.');
    } finally {
      setAbLoading(false);
    }
  };

  const openFeedbackModal = (log: QueryLog) => {
    setSelectedLog(log);
    setFeedbackScores({
      relevance_score: log.relevance_score || 5,
      accuracy_score: log.accuracy_score || 5,
      completeness_score: log.completeness_score || 5,
      hallucination_score: log.hallucination_score || 5,
      context_quality_score: log.context_quality_score || 5,
      overall_rating: log.overall_rating || 5,
      feedback_notes: log.feedback_notes || '',
    });
  };

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLog) return;
    try {
      const res = await fetch('/api/admin/analytics/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          logId: selectedLog.id,
          ...feedbackScores,
        }),
      });
      if (res.ok) {
        showToast('success', 'RAG Evaluation feedback saved.');
        setSelectedLog(null);
        fetchAnalytics();
      } else {
        showToast('error', 'Failed to save feedback.');
      }
    } catch (_) {
      showToast('error', 'Network error saving evaluation.');
    }
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', minHeight: '60vh', alignItems: 'center', justifyContent: 'center' }}>
        <div className="typing-indicator">
          <div className="typing-dot" />
          <div className="typing-dot" />
          <div className="typing-dot" />
        </div>
      </div>
    );
  }

  const { documents, chunkTypes, embeddingStats, llmStats, chunkingComparisons, queryLogs, configurations } = analyticsData || {};

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '32px', animation: 'fadeIn 0.5s ease-out' }}>
      {/* Page Title */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 className="dashboard-title" style={{ fontSize: '2.2rem', fontWeight: '800', textAlign: 'left', marginBottom: '8px' }}>
            Observability & Evaluation
          </h1>
          <p style={{ color: 'var(--text-secondary)' }}>Observe RAG pipeline latency, compare embedding models, and run A/B query test evaluations.</p>
        </div>
      </div>

      {/* Tabs Menu */}
      <div style={{ display: 'flex', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', gap: '20px' }}>
        {(['summary', 'configs', 'debugger', 'abtest', 'logs'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              padding: '12px 8px',
              background: 'transparent',
              border: 'none',
              borderBottom: activeTab === tab ? '2px solid var(--primary)' : '2px solid transparent',
              color: activeTab === tab ? 'white' : 'var(--text-secondary)',
              fontWeight: activeTab === tab ? '600' : '400',
              cursor: 'pointer',
              fontSize: '0.95rem',
              transition: 'all 0.2s',
            }}
          >
            {tab === 'summary' && '📈 Telemetry Summary'}
            {tab === 'configs' && '⚙️ Experiment Configs'}
            {tab === 'debugger' && '🔍 Live Debugger'}
            {tab === 'abtest' && '⚖️ A/B Evaluator'}
            {tab === 'logs' && '📝 Evaluation Logs'}
          </button>
        ))}
      </div>

      {/* Toast Notification */}
      {toast && (
        <div
          className="glass-card"
          style={{
            position: 'fixed',
            top: '24px',
            right: '24px',
            padding: '14px 20px',
            borderLeft: toast.type === 'success' ? '4px solid #10B981' : '4px solid #EF4444',
            color: toast.type === 'success' ? '#10B981' : '#EF4444',
            background: toast.type === 'success' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)',
            zIndex: 9999,
            fontSize: '0.9rem',
            animation: 'slideIn 0.3s ease-out',
            boxShadow: '0 10px 15px rgba(0, 0, 0, 0.3)',
          }}
        >
          {toast.message}
        </div>
      )}

      {/* SECTION: SUMMARY & TELEMETRY */}
      {activeTab === 'summary' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
          {/* Document Telemetry Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '20px' }}>
            <div className="glass-card" style={{ padding: '24px', textAlign: 'left' }}>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '600', marginBottom: '8px' }}>TOTAL DOCUMENTS</div>
              <div style={{ fontSize: '1.8rem', fontWeight: '800' }}>{documents?.total || 0}</div>
              <div style={{ fontSize: '0.75rem', color: '#10B981', marginTop: '6px' }}>{documents?.completed || 0} Completed Ingestion</div>
            </div>
            <div className="glass-card" style={{ padding: '24px', textAlign: 'left' }}>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '600', marginBottom: '8px' }}>TOTAL PAGES</div>
              <div style={{ fontSize: '1.8rem', fontWeight: '800' }}>{documents?.pages || 0}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '6px' }}>From Docling Layout Analysis</div>
            </div>
            <div className="glass-card" style={{ padding: '24px', textAlign: 'left' }}>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '600', marginBottom: '8px' }}>TOTAL VECTOR CHUNKS</div>
              <div style={{ fontSize: '1.8rem', fontWeight: '800' }}>{documents?.chunks || 0}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '6px' }}>Stored in pgvector</div>
            </div>
            <div className="glass-card" style={{ padding: '24px', textAlign: 'left' }}>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '600', marginBottom: '8px' }}>AVG CHUNK SIZE</div>
              <div style={{ fontSize: '1.8rem', fontWeight: '800' }}>{documents?.avg_chunk_size || 0} tkn</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '6px' }}>Range: {documents?.min_chunk_size || 0} - {documents?.max_chunk_size || 0} tokens</div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: '24px' }}>
            {/* Chunk Types Distribution */}
            <div className="glass-card" style={{ padding: '24px' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '20px', textAlign: 'left' }}>Chunk Elements Distribution</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {chunkTypes && chunkTypes.length > 0 ? (
                  chunkTypes.map((c: any) => {
                    const pct = Math.round((c.count / (documents?.chunks || 1)) * 100);
                    return (
                      <div key={c.chunk_type} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                          <span style={{ textTransform: 'capitalize', fontWeight: '600' }}>{c.chunk_type} chunks</span>
                          <span style={{ color: 'var(--text-muted)' }}>{c.count} ({pct}%)</span>
                        </div>
                        <div style={{ width: '100%', height: '6px', background: 'rgba(255, 255, 255, 0.05)', borderRadius: '3px', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', background: 'var(--primary)', borderRadius: '3px' }} />
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div style={{ color: 'var(--text-muted)', fontSize: '0.9rem', padding: '20px' }}>No chunks ingested yet.</div>
                )}
              </div>
            </div>

            {/* Embedding Performance Table */}
            <div className="glass-card" style={{ padding: '24px' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '20px', textAlign: 'left' }}>Embedding Performance Telemetry</h3>
              <div className="table-container" style={{ margin: 0 }}>
                <table className="table-dr" style={{ fontSize: '0.85rem' }}>
                  <thead>
                    <tr>
                      <th>Embedding Model</th>
                      <th>Success Runs</th>
                      <th>Avg Latency</th>
                      <th>Largest Batch</th>
                    </tr>
                  </thead>
                  <tbody>
                    {embeddingStats && embeddingStats.length > 0 ? (
                      embeddingStats.map((stat: any) => (
                        <tr key={stat.embedding_model}>
                          <td style={{ fontWeight: '600', color: 'white' }}>{stat.embedding_model}</td>
                          <td>{stat.success_count}</td>
                          <td>{Math.round(stat.avg_embedding_time_ms)} ms</td>
                          <td>{stat.largest_batch_chunks || 0} chunks</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No embedding operations logged.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '24px' }}>
            {/* LLM Inference Stats */}
            <div className="glass-card" style={{ padding: '24px' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '20px', textAlign: 'left' }}>LLM Generation Performance</h3>
              <div className="table-container" style={{ margin: 0 }}>
                <table className="table-dr" style={{ fontSize: '0.85rem' }}>
                  <thead>
                    <tr>
                      <th>LLM Model</th>
                      <th>Queries</th>
                      <th>Avg Gen Latency</th>
                      <th>Avg Context Size</th>
                      <th>Tokens (In/Out)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {llmStats && llmStats.length > 0 ? (
                      llmStats.map((stat: any) => (
                        <tr key={stat.llm_name}>
                          <td style={{ fontWeight: '600', color: 'white' }}>{stat.llm_name}</td>
                          <td>{stat.query_count}</td>
                          <td>{Math.round(stat.avg_generation_time_ms)} ms</td>
                          <td>{Math.round(stat.avg_context_size)} tkn</td>
                          <td>{stat.total_prompt_tokens || 0} / {stat.total_completion_tokens || 0}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No LLM executions logged.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Chunking Strategies Performance Comparisons */}
            <div className="glass-card" style={{ padding: '24px' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '20px', textAlign: 'left' }}>RAG Strategic Evaluation</h3>
              <div className="table-container" style={{ margin: 0 }}>
                <table className="table-dr" style={{ fontSize: '0.85rem' }}>
                  <thead>
                    <tr>
                      <th>Strategy</th>
                      <th>Avg Latency</th>
                      <th>Avg Relevance</th>
                      <th>Avg Accuracy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {chunkingComparisons && chunkingComparisons.length > 0 ? (
                      chunkingComparisons.map((c: any) => (
                        <tr key={c.chunking_strategy}>
                          <td style={{ fontWeight: '600', color: 'white', textTransform: 'capitalize' }}>
                            {c.chunking_strategy?.replace(/_/g, ' ')}
                          </td>
                          <td>{Math.round(c.avg_latency_ms)} ms</td>
                          <td style={{ color: '#10B981', fontWeight: '600' }}>
                            {c.avg_relevance ? `${parseFloat(c.avg_relevance).toFixed(1)}/5` : 'N/A'}
                          </td>
                          <td style={{ color: '#60A5FA', fontWeight: '600' }}>
                            {c.avg_accuracy ? `${parseFloat(c.avg_accuracy).toFixed(1)}/5` : 'N/A'}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No comparative evaluations stored.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION: CONFIGURATIONS / EXPERIMENTS */}
      {activeTab === 'configs' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '32px' }}>
          {/* Configurations list */}
          <div className="glass-card" style={{ padding: '24px' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: '700', marginBottom: '24px', textAlign: 'left' }}>AI Pipeline Templates</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {configurations && configurations.map((config: Configuration) => (
                <div
                  key={config.id}
                  style={{
                    padding: '16px 20px',
                    borderRadius: '12px',
                    border: config.is_active ? '1px solid rgba(99, 102, 241, 0.4)' : '1px solid rgba(255, 255, 255, 0.08)',
                    background: config.is_active ? 'rgba(99, 102, 241, 0.06)' : 'rgba(255, 255, 255, 0.02)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <span style={{ fontWeight: '700', fontSize: '1.05rem', color: 'white' }}>{config.name}</span>
                      {config.is_active && (
                        <span style={{ marginLeft: '10px', padding: '2px 8px', borderRadius: '4px', background: 'rgba(16, 185, 129, 0.15)', color: '#34D399', fontSize: '0.75rem', fontWeight: '700' }}>
                          ACTIVE PIPELINE
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '10px' }}>
                      {!config.is_active && (
                        <button
                          onClick={() => handleToggleConfig(config.id)}
                          style={{
                            padding: '6px 12px',
                            background: 'var(--primary)',
                            border: 'none',
                            borderRadius: '6px',
                            color: 'white',
                            fontWeight: '600',
                            fontSize: '0.8rem',
                            cursor: 'pointer',
                          }}
                        >
                          Activate
                        </button>
                      )}
                      {config.name !== 'Default Config' && !config.is_active && (
                        <button
                          onClick={() => handleDeleteConfig(config.id)}
                          style={{
                            padding: '6px 12px',
                            background: 'rgba(239, 68, 68, 0.1)',
                            border: '1px solid rgba(239, 68, 68, 0.2)',
                            color: '#F87171',
                            borderRadius: '6px',
                            fontWeight: '600',
                            fontSize: '0.8rem',
                            cursor: 'pointer',
                          }}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                  
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    <div>🤖 LLM: <strong style={{ color: 'white' }}>{config.llm_model}</strong></div>
                    <div>🧠 Embedding: <strong style={{ color: 'white' }}>{config.embedding_model}</strong></div>
                    <div>🥞 Chunker: <strong style={{ color: 'white', textTransform: 'capitalize' }}>{config.chunking_strategy?.replace(/_/g, ' ')}</strong></div>
                    <div>📏 Size: <strong style={{ color: 'white' }}>{config.chunk_target_tokens} tokens</strong></div>
                    <div>🔗 Top-K Chunks: <strong style={{ color: 'white' }}>{config.top_k}</strong></div>
                    <div>📁 Overlap: <strong style={{ color: 'white' }}>{config.chunk_overlap}</strong></div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Form to create configuration */}
          <div className="glass-card" style={{ padding: '24px', height: 'fit-content' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: '700', marginBottom: '24px', textAlign: 'left' }}>Create AI Pipeline Config</h3>
            <form onSubmit={handleCreateConfig} style={{ display: 'flex', flexDirection: 'column', gap: '16px', textAlign: 'left' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Configuration Name</label>
                <input
                  type="text"
                  placeholder="e.g. Experiment Qwen Semantic"
                  value={newConfig.name}
                  onChange={(e) => setNewConfig({ ...newConfig, name: e.target.value })}
                  style={{ width: '100%', padding: '10px 14px', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>LLM Model Name</label>
                  <select
                    value={newConfig.llm_model}
                    onChange={(e) => setNewConfig({ ...newConfig, llm_model: e.target.value })}
                    style={{ width: '100%', padding: '10px 14px', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                  >
                    <option value="qwen3:14b">qwen3:14b (Powerful)</option>
                    <option value="llama3.2:1b">llama3.2:1b (Fast)</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Embedding Model</label>
                  <select
                    value={newConfig.embedding_model}
                    onChange={(e) => setNewConfig({ ...newConfig, embedding_model: e.target.value })}
                    style={{ width: '100%', padding: '10px 14px', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                  >
                    <option value="bge-m3">bge-m3 (Dense)</option>
                  </select>
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Chunking Strategy</label>
                <select
                  value={newConfig.chunking_strategy}
                  onChange={(e) => setNewConfig({ ...newConfig, chunking_strategy: e.target.value })}
                  style={{ width: '100%', padding: '10px 14px', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                >
                  <option value="semantic_size_aware">Semantic + Size-Aware</option>
                  <option value="paragraph">Paragraph Splitter</option>
                </select>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Target Chunks</label>
                  <input
                    type="number"
                    value={newConfig.chunk_target_tokens}
                    onChange={(e) => setNewConfig({ ...newConfig, chunk_target_tokens: parseInt(e.target.value, 10) || 450 })}
                    style={{ width: '100%', padding: '10px 14px', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Overlap</label>
                  <select
                    value={newConfig.chunk_overlap}
                    onChange={(e) => setNewConfig({ ...newConfig, chunk_overlap: e.target.value })}
                    style={{ width: '100%', padding: '10px 14px', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                  >
                    <option value="sentence">Sentence Carryover</option>
                    <option value="none">None</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Top-K</label>
                  <input
                    type="number"
                    value={newConfig.top_k}
                    onChange={(e) => setNewConfig({ ...newConfig, top_k: parseInt(e.target.value, 10) || 5 })}
                    style={{ width: '100%', padding: '10px 14px', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                  />
                </div>
              </div>

              <button
                type="submit"
                style={{
                  padding: '12px',
                  background: 'linear-gradient(135deg, var(--primary), var(--secondary))',
                  border: 'none',
                  borderRadius: '8px',
                  color: 'white',
                  fontWeight: '600',
                  cursor: 'pointer',
                  textAlign: 'center',
                  marginTop: '10px',
                }}
              >
                Create Experiment Config 💾
              </button>
            </form>
          </div>
        </div>
      )}

      {/* SECTION: LIVE PIPELINE DEBUGGER */}
      {activeTab === 'debugger' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', textAlign: 'left' }}>
          <div className="glass-card" style={{ padding: '24px' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: '700', marginBottom: '8px' }}>RAG In-Depth Pipeline Inspection</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '20px' }}>
              Type any query to debug the entire pipeline flow (Query ➔ Embedding vector ➔ pgvector similarity search ➔ Context Prompt ➔ Final LLM answer).
            </p>
            
            <form onSubmit={handleRunDebugger} style={{ display: 'flex', gap: '12px' }}>
              <input
                type="text"
                placeholder="e.g. What is the duration of enabling public access?"
                value={debugQuery}
                onChange={(e) => setDebugQuery(e.target.value)}
                style={{ flex: 1, padding: '12px 16px', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
              />
              <button
                type="submit"
                disabled={debugLoading}
                style={{
                  padding: '12px 24px',
                  background: 'var(--primary)',
                  border: 'none',
                  borderRadius: '8px',
                  color: 'white',
                  fontWeight: '600',
                  cursor: 'pointer',
                }}
              >
                {debugLoading ? 'Debugging...' : 'Trace Pipeline 🔍'}
              </button>
            </form>
          </div>

          {debugResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              {/* Latency Timing Telemetry */}
              <div className="glass-card" style={{ padding: '20px', display: 'flex', justifyItems: 'space-between', gap: '24px' }}>
                <div>⏱️ Ingest/Embedding: <strong style={{ color: 'white' }}>{debugResult.embeddingTime} ms</strong></div>
                <div>⚡ DB Retrieval: <strong style={{ color: 'white' }}>{debugResult.retrievalTime} ms</strong></div>
                <div>🤖 LLM Inference: <strong style={{ color: 'white' }}>{debugResult.generationTime} ms</strong></div>
                <div>🔮 Total Latency: <strong style={{ color: '#60A5FA' }}>{debugResult.totalLatency} ms</strong></div>
              </div>

              {/* Retrieved Chunks Trace */}
              <div className="glass-card" style={{ padding: '24px' }}>
                <h4 style={{ fontSize: '1.05rem', fontWeight: '700', marginBottom: '16px' }}>1. pgvector Retrieved Context Chunks</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {debugResult.chunks && debugResult.chunks.map((chunk: any, idx: number) => (
                    <div key={idx} style={{ padding: '14px', borderRadius: '8px', border: '1px solid rgba(255, 255, 255, 0.06)', background: 'rgba(255, 255, 255, 0.01)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                        <span>📂 {chunk.filename} (Page {chunk.page_number || 'N/A'}) - {chunk.heading || 'No Heading'}</span>
                        <span style={{ color: '#10B981', fontWeight: '700' }}>Similarity: {(chunk.similarity * 100).toFixed(1)}%</span>
                      </div>
                      <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: '0.85rem', color: 'white', fontFamily: 'monospace' }}>
                        {chunk.chunk_text}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>

              {/* Final Answer */}
              <div className="glass-card" style={{ padding: '24px', borderLeft: '4px solid var(--primary)' }}>
                <h4 style={{ fontSize: '1.05rem', fontWeight: '700', marginBottom: '12px' }}>2. Generated LLM Answer</h4>
                <p style={{ margin: 0, fontSize: '0.95rem', color: 'white', lineHeight: '1.6' }}>
                  {debugResult.answer}
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION: A/B TESTING */}
      {activeTab === 'abtest' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', textAlign: 'left' }}>
          <div className="glass-card" style={{ padding: '24px' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: '700', marginBottom: '12px' }}>Side-by-Side A/B Evaluation</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '20px' }}>
              Run the same query against two separate configurations simultaneously to evaluate performance, accuracy, and output differences side-by-side.
            </p>
            
            <form onSubmit={handleRunAbTest} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Pipeline Config A</label>
                  <select
                    value={configAId}
                    onChange={(e) => setConfigAId(parseInt(e.target.value, 10))}
                    style={{ width: '100%', padding: '10px 14px', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                  >
                    {configurations && configurations.map((c: any) => (
                      <option key={c.id} value={c.id}>{c.name} ({c.llm_model})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Pipeline Config B</label>
                  <select
                    value={configBId}
                    onChange={(e) => setConfigBId(parseInt(e.target.value, 10))}
                    style={{ width: '100%', padding: '10px 14px', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                  >
                    {configurations && configurations.map((c: any) => (
                      <option key={c.id} value={c.id}>{c.name} ({c.llm_model})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '12px' }}>
                <input
                  type="text"
                  placeholder="Type A/B test query..."
                  value={abQuery}
                  onChange={(e) => setAbQuery(e.target.value)}
                  style={{ flex: 1, padding: '12px 16px', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '8px', color: 'white' }}
                />
                <button
                  type="submit"
                  disabled={abLoading}
                  style={{
                    padding: '12px 24px',
                    background: 'var(--primary)',
                    border: 'none',
                    borderRadius: '8px',
                    color: 'white',
                    fontWeight: '600',
                    cursor: 'pointer',
                  }}
                >
                  {abLoading ? 'Evaluating...' : 'Run A/B Test ⚖️'}
                </button>
              </div>
            </form>
          </div>

          {abResult && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
              {/* Pipeline A Column */}
              <div className="glass-card" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <h4 style={{ fontSize: '1.1rem', fontWeight: '700', color: 'var(--primary)', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', paddingBottom: '12px' }}>
                  Pipeline A Output
                </h4>
                <div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>LATENCY breakdown:</div>
                  <div style={{ fontSize: '0.85rem', color: 'white', margin: '4px 0' }}>
                    Embed: {abResult.resultA.embeddingTime}ms \| Retrieval: {abResult.resultA.retrievalTime}ms \| Gen: {abResult.resultA.generationTime}ms
                  </div>
                  <div style={{ fontSize: '1rem', fontWeight: '700', color: '#60A5FA' }}>
                    Total: {abResult.resultA.totalLatency} ms
                  </div>
                </div>

                <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: '16px' }}>
                  <div style={{ fontSize: '0.85rem', fontWeight: '600', marginBottom: '8px', color: 'var(--text-secondary)' }}>Generated Answer:</div>
                  <p style={{ margin: 0, fontSize: '0.9rem', color: 'white', lineHeight: '1.5' }}>
                    {abResult.resultA.answer}
                  </p>
                </div>

                <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: '16px' }}>
                  <div style={{ fontSize: '0.85rem', fontWeight: '600', marginBottom: '8px', color: 'var(--text-secondary)' }}>Retrieved Chunks:</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {abResult.resultA.chunks?.map((c: any, idx: number) => (
                      <div key={idx} style={{ fontSize: '0.8rem', padding: '8px', background: 'rgba(255,255,255,0.02)', borderRadius: '6px' }}>
                        📄 {c.filename} - Page {c.page_number} ({(c.similarity * 100).toFixed(1)}%)
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Pipeline B Column */}
              <div className="glass-card" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <h4 style={{ fontSize: '1.1rem', fontWeight: '700', color: 'var(--secondary)', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', paddingBottom: '12px' }}>
                  Pipeline B Output
                </h4>
                <div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>LATENCY breakdown:</div>
                  <div style={{ fontSize: '0.85rem', color: 'white', margin: '4px 0' }}>
                    Embed: {abResult.resultB.embeddingTime}ms \| Retrieval: {abResult.resultB.retrievalTime}ms \| Gen: {abResult.resultB.generationTime}ms
                  </div>
                  <div style={{ fontSize: '1rem', fontWeight: '700', color: '#60A5FA' }}>
                    Total: {abResult.resultB.totalLatency} ms
                  </div>
                </div>

                <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: '16px' }}>
                  <div style={{ fontSize: '0.85rem', fontWeight: '600', marginBottom: '8px', color: 'var(--text-secondary)' }}>Generated Answer:</div>
                  <p style={{ margin: 0, fontSize: '0.9rem', color: 'white', lineHeight: '1.5' }}>
                    {abResult.resultB.answer}
                  </p>
                </div>

                <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.08)', paddingTop: '16px' }}>
                  <div style={{ fontSize: '0.85rem', fontWeight: '600', marginBottom: '8px', color: 'var(--text-secondary)' }}>Retrieved Chunks:</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {abResult.resultB.chunks?.map((c: any, idx: number) => (
                      <div key={idx} style={{ fontSize: '0.8rem', padding: '8px', background: 'rgba(255,255,255,0.02)', borderRadius: '6px' }}>
                        📄 {c.filename} - Page {c.page_number} ({(c.similarity * 100).toFixed(1)}%)
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION: QUERY LOGS & HUMAN GRADING */}
      {activeTab === 'logs' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', textAlign: 'left' }}>
          <div className="glass-card" style={{ padding: '24px' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: '700', marginBottom: '8px' }}>RAG Ingestion Query History logs</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '20px' }}>
              Inspect recent queries processed by the RAG system and click **"Evaluate Result"** to manually log quality feedback scores.
            </p>

            <div className="table-container" style={{ margin: 0 }}>
              <table className="table-dr">
                <thead>
                  <tr>
                    <th>Query</th>
                    <th>LLM / Chunking</th>
                    <th>Latency</th>
                    <th>Feedback Scores</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {queryLogs && queryLogs.length > 0 ? (
                    queryLogs.map((log: QueryLog) => (
                      <tr key={log.id}>
                        <td style={{ maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={log.user_query}>
                          <strong style={{ color: 'white' }}>{log.user_query}</strong>
                        </td>
                        <td style={{ fontSize: '0.8rem' }}>
                          <div>🤖 {log.selected_model}</div>
                          <div style={{ color: 'var(--text-muted)' }}>🥞 {log.chunking_strategy}</div>
                        </td>
                        <td>{log.total_latency_ms} ms</td>
                        <td style={{ fontSize: '0.8rem' }}>
                          {log.overall_rating ? (
                            <span style={{ color: '#10B981', fontWeight: '600' }}>
                              ⭐ {log.overall_rating}/5 (Acc: {log.accuracy_score || 0})
                            </span>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>Unevaluated</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            onClick={() => openFeedbackModal(log)}
                            style={{
                              padding: '6px 12px',
                              background: 'rgba(99, 102, 241, 0.15)',
                              border: '1px solid rgba(99, 102, 241, 0.3)',
                              color: 'white',
                              borderRadius: '6px',
                              fontWeight: '600',
                              fontSize: '0.8rem',
                              cursor: 'pointer',
                            }}
                          >
                            Evaluate Result 📝
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No queries logged yet. Ask the widget chatbot a question first!</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Modal overlay for feedback */}
          {selectedLog && (
            <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0, 0, 0, 0.8)', zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div className="glass-card" style={{ padding: '32px', width: '500px', maxHeight: '90vh', overflowY: 'auto' }}>
                <h3 style={{ fontSize: '1.25rem', fontWeight: '800', marginBottom: '8px' }}>RAG Response Human Evaluation</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginBottom: '24px' }}>Query: "{selectedLog.user_query}"</p>
                
                <form onSubmit={handleSubmitFeedback} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {([
                    { key: 'relevance_score', label: '1. Relevance (Does it answer the intent?)' },
                    { key: 'accuracy_score', label: '2. Accuracy (Are facts correct?)' },
                    { key: 'completeness_score', label: '3. Completeness (Are details missing?)' },
                    { key: 'hallucination_score', label: '4. Hallucination (Is it free from fabricated facts? 5=Clean, 1=Heavy)' },
                    { key: 'context_quality_score', label: '5. Context Quality (Was context sufficient?)' },
                    { key: 'overall_rating', label: 'Overall Rating (General satisfaction)' }
                  ] as const).map(({ key, label }) => (
                    <div key={key}>
                      <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>{label}</label>
                      <select
                        value={feedbackScores[key]}
                        onChange={(e) => setFeedbackScores({ ...feedbackScores, [key]: parseInt(e.target.value, 10) })}
                        style={{ width: '100%', padding: '8px 12px', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '6px', color: 'white' }}
                      >
                        <option value={5}>⭐⭐⭐⭐⭐ 5 (Excellent)</option>
                        <option value={4}>⭐⭐⭐⭐ 4 (Good)</option>
                        <option value={3}>⭐⭐⭐ 3 (Acceptable)</option>
                        <option value={2}>⭐⭐ 2 (Poor)</option>
                        <option value={1}>⭐ 1 (Unacceptable)</option>
                      </select>
                    </div>
                  ))}

                  <div>
                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '600', marginBottom: '6px' }}>Comments / Evaluation Notes</label>
                    <textarea
                      placeholder="e.g. Correctly answered the duration, mapped empty table cell accurately."
                      value={feedbackScores.feedback_notes}
                      onChange={(e) => setFeedbackScores({ ...feedbackScores, feedback_notes: e.target.value })}
                      style={{ width: '100%', padding: '10px 12px', height: '80px', background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '6px', color: 'white' }}
                    />
                  </div>

                  <div style={{ display: 'flex', gap: '12px', marginTop: '10px' }}>
                    <button
                      type="submit"
                      style={{
                        flex: 1,
                        padding: '12px',
                        background: 'var(--primary)',
                        border: 'none',
                        borderRadius: '6px',
                        color: 'white',
                        fontWeight: '600',
                        cursor: 'pointer',
                      }}
                    >
                      Save Evaluation 💾
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedLog(null)}
                      style={{
                        padding: '12px 20px',
                        background: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        color: 'white',
                        borderRadius: '6px',
                        fontWeight: '600',
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
