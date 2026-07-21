import { query } from '../lib/db';
import { makeOllamaRequest, getOllamaModel } from './ollama';

/**
 * Runs an asynchronous background evaluation of a RAG bot response using an LLM-as-a-Judge.
 * Automatically saves the scores (relevance, accuracy, completeness, hallucination, context quality) to the database.
 */
export async function runAutoEvaluation(
  logId: number,
  userQuery: string,
  botResponse: string,
  chunks: any[]
): Promise<void> {
  try {
    const contextText = chunks.map((c: any) => c.chunk_text).join('\n\n');
    
    // Dynamically retrieve the best available model for evaluation (preferring qwen3:14b)
    const judgeModel = await getOllamaModel('qwen3:14b');
    
    const evaluationPrompt = `You are an expert AI evaluator judging a Retrieval-Augmented Generation (RAG) system response.
Analyze the user's query, the retrieved context documentation, and the chatbot's generated response.

User Query: "${userQuery}"

Retrieved Context Documentation:
---
${contextText}
---

Generated Chatbot Response:
"${botResponse}"

Evaluate the chatbot response on a scale of 1 to 5 for the following metrics:
1. relevance_score: Does the response directly address the user's query? (1 = completely irrelevant, 5 = perfectly relevant)
2. accuracy_score: Is the response factually correct and aligned with the provided context documentation? (1 = completely incorrect/contradicts context, 5 = perfectly correct)
3. completeness_score: Does the response fully answer the user's query with all necessary details from the context? (1 = extremely brief/missing major points, 5 = fully detailed and complete)
4. hallucination_score: Does the response contain information NOT supported by the context documentation? (1 = highly hallucinated, contains completely fabricated facts; 5 = no hallucination, uses only supported facts)
5. context_quality_score: Was the retrieved context documentation actually helpful and high-quality for answering this query? (1 = completely useless context, 5 = perfect context)
6. overall_rating: An overall rating of the response quality. (1 = very poor, 5 = excellent)

Write a very brief feedback note (1-2 sentences) explaining your ratings (feedback_notes).

You MUST respond ONLY with a raw JSON object in the following format. Do not include markdown code block syntax (like \`\`\`json), no preamble, and no explanation.
{
  "relevance_score": number,
  "accuracy_score": number,
  "completeness_score": number,
  "hallucination_score": number,
  "context_quality_score": number,
  "overall_rating": number,
  "feedback_notes": "string"
}`;

    console.log(`[Auto-Evaluation] Evaluating query log ID ${logId} using judge model: ${judgeModel}...`);

    const response = await makeOllamaRequest('/api/chat', {
      model: judgeModel,
      messages: [
        { role: 'user', content: evaluationPrompt }
      ],
      stream: false,
      options: {
        temperature: 0.1
      }
    });

    const responseContent = response.message?.content || '';
    
    // Robustly clean and extract JSON object
    const jsonMatch = responseContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error(`Failed to find JSON object in judge response: ${responseContent}`);
    }
    
    const parsed = JSON.parse(jsonMatch[0].trim());
    
    // Update the query log row with the automatic evaluation ratings
    await query(`
      UPDATE rag_query_logs
      SET 
        relevance_score = $1,
        accuracy_score = $2,
        completeness_score = $3,
        hallucination_score = $4,
        context_quality_score = $5,
        overall_rating = $6,
        feedback_notes = $7
      WHERE id = $8
    `, [
      Math.min(5, Math.max(1, parsed.relevance_score || 3)),
      Math.min(5, Math.max(1, parsed.accuracy_score || 3)),
      Math.min(5, Math.max(1, parsed.completeness_score || 3)),
      Math.min(5, Math.max(1, parsed.hallucination_score || 3)),
      Math.min(5, Math.max(1, parsed.context_quality_score || 3)),
      Math.min(5, Math.max(1, parsed.overall_rating || 3)),
      parsed.feedback_notes || 'Automatically evaluated by judge LLM.',
      logId
    ]);

    console.log(`[Auto-Evaluation] Successfully evaluated and updated query log ID ${logId}`);
  } catch (err: any) {
    console.error(`[Auto-Evaluation Error] Failed to evaluate query log ID ${logId}:`, err.message);
  }
}
