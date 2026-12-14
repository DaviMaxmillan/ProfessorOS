'use client'

import { useEffect, useRef, useState } from 'react'
import { Plus, Calculator, Settings, X, Edit2, StickyNote, FileSpreadsheet } from 'lucide-react'
import { createActivityAction, saveGradesAction, saveAllGradesAction, updateClassCalculationMethod, deleteActivityAction, updateStudentNameAction, saveEnrollmentNotesAction } from '@/app/actions/diary'
import { buildGradesSheet, exportSheetXLSX } from '@/lib/exportClass'
import {
  cellKey,
  changedActivityIds,
  changedCellKeys,
  draftToPayload,
  type ChangedCell,
  type GradeDraft,
} from '@/lib/gradeDraft'
import type { ClassDetail } from '@/lib/types'
import { calculateGrades, gradeStanding, PASSING_GRADE, type GradeEntry, type GradeInput } from '@/lib/grades'

type GradesTabProps = {
  classData: ClassDetail
  /** O rascunho vive no ClassTabs, para sobreviver à troca de aba. */
  draft: GradeDraft
  setDraft: React.Dispatch<React.SetStateAction<GradeDraft>>
  /** As células que estão diferentes do banco. */
  pendentes: ChangedCell[]
}

export default function GradesTab({ classData, draft, setDraft, pendentes }: GradesTabProps) {
  const areaDeRolagemRef = useRef<HTMLDivElement>(null)
  const barraDeTopoRef = useRef<HTMLDivElement>(null)
  const medidaDaBarraRef = useRef<HTMLDivElement>(null)
  const [isAddingActivity, setIsAddingActivity] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [calcMethod, setCalcMethod] = useState(classData.calculationMethod || 'SUM')
  const [notesModal, setNotesModal] = useState<{ enrollmentId: string; studentName: string; currentNotes: string } | null>(null)
  const [notesText, setNotesText] = useState('')
  const [isSavingNotes, setIsSavingNotes] = useState(false)
  
  // gradesState shape: { [enrollmentId]: { [activityId]: number | null } }
  const gradesState = draft
  const setGradesState = setDraft

  const celulasPendentes = changedCellKeys(pendentes)

  /** Borda âmbar na célula que ainda não foi gravada. */
  const estiloDaCelula = (enrollmentId: string, activityId: string, base: React.CSSProperties) =>
    celulasPendentes.has(cellKey(enrollmentId, activityId))
      ? { ...base, border: '1px solid #f59e0b', background: 'rgba(245, 158, 11, 0.12)' }
      : base

  const b1Activities = classData.activities.filter((a) => a.bimester === 1)
  const b2Activities = classData.activities.filter((a) => a.bimester === 2)
  const afActivities = classData.activities.filter((a) => a.bimester === 3)

  const handleGradeChange = (enrollmentId: string, activityId: string, val: string) => {
    const num = parseFloat(val)
    setGradesState(prev => ({
      ...prev,
      [enrollmentId]: {
        ...prev[enrollmentId],
        [activityId]: isNaN(num) ? null : num
      }
    }))
  }

  /**
   * Salva todas as atividades que têm nota alterada, numa transação só.
   *
   * O botão por coluna continua existindo, mas ele era a única forma de
   * gravar: quem lançava várias provas e clicava num "Salvar" só perdia o
   * resto sem aviso.
   */
  const handleSaveAll = async () => {
    if (pendentes.length === 0) return
    setIsSaving(true)

    const payload = draftToPayload(classData.enrollments, pendentes, gradesState)
    const result = await saveAllGradesAction(classData.id, payload)

    setIsSaving(false)
    alert(result.message)
  }

  const handleMethodChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const method = e.target.value
    setCalcMethod(method)
    await updateClassCalculationMethod(classData.id, method)
  }

  /**
   * As notas que estão na tela, no formato do cálculo compartilhado.
   *
   * Só entram as que têm valor: uma célula vazia é "sem nota", não "zero".
   */
  const notasDaTela = (enrollmentId: string): GradeEntry[] =>
    classData.activities
      .map(act => ({ activityId: act.id, value: gradesState[enrollmentId]?.[act.id] }))
      .filter((g): g is GradeEntry => typeof g.value === 'number')

  const calculateFinalAvg = (enrollmentId: string) => {
    const r = calculateGrades(classData.activities, notasDaTela(enrollmentId), calcMethod)

    return {
      b1Avg: r.b1Avg.toFixed(1),
      b2Avg: r.b2Avg.toFixed(1),
      afAvg: r.afAvg !== null ? r.afAvg.toFixed(1) : null,
      // Duas casas: é o valor que vai ser copiado para o sistema da Unifran, e
      // arredondar para uma casa mudaria a nota (7,5 com peso 3 = 2,25).
      afAvgComPeso: r.afAvg !== null ? r.afAvg.toFixed(2) : null,
      final: r.final.toFixed(1),
      /** Só quem está abaixo da média nos dois bimestres faz AF. */
      precisaDeAf: r.finalBeforeAf < PASSING_GRADE,
    }
  }


  const handleCreateActivity = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    formData.append('classId', classData.id)
    
    const result = await createActivityAction(formData)
    if (result.success) {
      setIsAddingActivity(false)
    } else {
      alert(result.message)
    }
  }

  // Uma segunda barra de rolagem horizontal, acima da tabela.
  //
  // A barra do navegador fica na borda de baixo da área que rola — ou seja,
  // depois do último aluno. Numa turma grande isso obriga a percorrer a turma
  // toda só para rolar de lado. Esta barra espelha a de baixo e fica logo
  // acima do cabeçalho, sempre ao alcance.
  useEffect(() => {
    const area = areaDeRolagemRef.current
    const topo = barraDeTopoRef.current
    const medida = medidaDaBarraRef.current
    if (!area || !topo || !medida) return

    // Decide, a cada mudança de largura, se a tabela cabe no espaço disponível.
    //
    // Quando cabe, o `overflow-x` sai de cena (classe `cabe`): ele transforma a
    // área num contentor de rolagem, e aí o cabeçalho preso ao topo passaria a
    // se prender nela em vez de na janela — deixando de acompanhar a rolagem da
    // página. Quando não cabe, o overflow volta e a barra de cima aparece.
    let cabiaAntes: boolean | null = null

    const sincronizarLargura = () => {
      const tabela = area.querySelector('table')
      if (!tabela) return

      const cabe = tabela.scrollWidth <= area.clientWidth

      // Alternar a classe muda o layout, então só mexe quando de fato virou.
      if (cabe !== cabiaAntes) {
        cabiaAntes = cabe
        area.classList.toggle('cabe', cabe)
      }

      medida.style.width = `${tabela.scrollWidth}px`
      topo.style.display = cabe ? 'none' : 'block'
    }

    // Espelhamento nos dois sentidos, com trava para um não reagir ao outro.
    let ecoando = false
    const daTabelaParaBarra = () => {
      if (ecoando) return
      ecoando = true
      topo.scrollLeft = area.scrollLeft
      ecoando = false
    }
    const daBarraParaTabela = () => {
      if (ecoando) return
      ecoando = true
      area.scrollLeft = topo.scrollLeft
      ecoando = false
    }

    sincronizarLargura()
    area.addEventListener('scroll', daTabelaParaBarra)
    topo.addEventListener('scroll', daBarraParaTabela)

    // A largura muda ao criar ou excluir atividade, e ao redimensionar.
    const observador = new ResizeObserver(sincronizarLargura)
    observador.observe(area)

    return () => {
      area.removeEventListener('scroll', daTabelaParaBarra)
      topo.removeEventListener('scroll', daBarraParaTabela)
      observador.disconnect()
    }
  }, [classData.activities.length])


  const handleSaveGrades = async (activityId: string) => {
    setIsSaving(true)

    // Célula vazia vai como `null` ("sem nota"), não como 0. Antes o `|| 0`
    // aqui zerava todo aluno ainda não corrigido: bastava lançar metade da
    // turma e salvar para a outra metade aparecer reprovada.
    const gradesData: Record<string, GradeInput> = {}
    classData.enrollments.forEach((e) => {
      const valor = gradesState[e.id]?.[activityId]
      gradesData[e.id] = typeof valor === 'number' ? valor : null
    })

    const result = await saveGradesAction(classData.id, activityId, gradesData)
    setIsSaving(false)
    alert(result.message)
  }

  const handleDeleteActivity = async (activityId: string) => {
    if (confirm('Tem certeza que deseja excluir esta atividade e todas as suas notas?')) {
      const result = await deleteActivityAction(classData.id, activityId)
      if (!result.success) {
        alert(result.message)
      }
    }
  }

  const handleEditStudent = async (studentId: string, currentName: string) => {
    const newName = prompt('Editar nome do aluno:', currentName)
    if (newName && newName.trim() !== '' && newName !== currentName) {
      const res = await updateStudentNameAction(studentId, newName)
      if (!res.success) {
        alert(res.message)
      }
    }
  }

  const handleOpenNotes = (enrollmentId: string, studentName: string, currentNotes: string) => {
    setNotesModal({ enrollmentId, studentName, currentNotes })
    setNotesText(currentNotes || '')
  }

  const handleSaveNotes = async () => {
    if (!notesModal) return
    setIsSavingNotes(true)
    const res = await saveEnrollmentNotesAction(notesModal.enrollmentId, notesText)
    setIsSavingNotes(false)
    if (res.success) {
      setNotesModal(null)
    } else {
      alert(res.message)
    }
  }

  return (
    <>
      <div className="glass-panel" style={{ padding: '24px' }}>
      
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
            <Calculator size={20} color="var(--accent)" /> 
            Diário de Notas
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            <Settings size={16} />
            Cálculo da Média:
            <select 
              value={calcMethod} 
              onChange={handleMethodChange}
              style={{ background: 'rgba(0,0,0,0.3)', color: '#fff', border: '1px solid var(--surface-border)', borderRadius: '4px', padding: '4px' }}
            >
              <option value="SUM">Soma (Ex: Max 5 + Max 5 = 10)</option>
              <option value="AVERAGE">Média (Ex: (10 + 10) / 2 = 10)</option>
            </select>
          </div>
        </div>
        
        {!isAddingActivity ? (
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <button
              onClick={() => {
                const ws = buildGradesSheet(classData)
                const label = `${classData.subject.name}${classData.turmaName ? `_${classData.turmaName}` : ''}_${classData.semester.name}`.replace(/[/\\?%*:|"<>]/g, '-')
                exportSheetXLSX(ws, 'Diário de Notas', `Notas_${label}.xlsx`)
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '10px 16px', background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.25)', color: '#10b981', borderRadius: '8px', cursor: 'pointer', fontSize: '0.9rem', fontWeight: 500 }}
            >
              <FileSpreadsheet size={16} /> Exportar XLSX
            </button>
            <button className="btn-primary" onClick={() => setIsAddingActivity(true)}>
              <Plus size={18} /> Nova Atividade
            </button>
          </div>
        ) : (
          <form onSubmit={handleCreateActivity} style={{ display: 'flex', gap: '8px', alignItems: 'center', background: 'rgba(0,0,0,0.2)', padding: '12px', borderRadius: '8px', flexWrap: 'wrap' }}>
            <select name="bimester" required style={{ padding: '8px', borderRadius: '4px', border: '1px solid var(--surface-border)', background: 'rgba(0,0,0,0.3)', color: '#fff' }}>
              <option value="1">1º Bimestre</option>
              <option value="2">2º Bimestre</option>
              <option value="3">Avaliação Final (AF)</option>
            </select>
            <input type="text" name="name" placeholder="Ex: Prova 1" required style={{ padding: '8px', borderRadius: '4px', border: '1px solid var(--surface-border)', background: 'rgba(0,0,0,0.3)', color: '#fff' }} />
            <input type="number" name="weight" placeholder="Peso (Ex: 2)" required step="0.1" min="0.1" style={{ padding: '8px', borderRadius: '4px', border: '1px solid var(--surface-border)', background: 'rgba(0,0,0,0.3)', color: '#fff', width: '120px' }} />
            <button type="submit" className="btn-primary" style={{ padding: '8px 16px' }}>Criar</button>
            <button type="button" onClick={() => setIsAddingActivity(false)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>Cancelar</button>
          </form>
        )}
      </div>

      {/* O aviso de nota por gravar.
          Sem ele, o único sinal de que algo faltava salvar era a planilha
          exportada sair vazia. */}
      {pendentes.length > 0 && (
        <div
          data-testid="notas-pendentes"
          style={{
            position: 'sticky', top: 0, zIndex: 6,
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: '16px', flexWrap: 'wrap',
            padding: '12px 16px', marginBottom: '12px', borderRadius: '8px',
            background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.4)',
          }}
        >
          <span style={{ color: '#f59e0b', fontWeight: 500 }}>
            {pendentes.length === 1
              ? '1 nota digitada ainda não foi salva'
              : `${pendentes.length} notas digitadas ainda não foram salvas`}
            {changedActivityIds(pendentes).length > 1 &&
              ` em ${changedActivityIds(pendentes).length} atividades`}
          </span>
          <button
            onClick={handleSaveAll}
            disabled={isSaving}
            className="btn-primary"
            style={{ padding: '8px 16px', cursor: isSaving ? 'wait' : 'pointer' }}
          >
            {isSaving ? 'Salvando...' : 'Salvar todas as notas'}
          </button>
        </div>
      )}

      <div className="grades-scroll-topo" ref={barraDeTopoRef}>
        <div ref={medidaDaBarraRef} />
      </div>

      <div className="grades-scroll" ref={areaDeRolagemRef}>
        <table className="grades-table">
          <thead>
            <tr>
              <th rowSpan={2} className="col-aluno" style={{ padding: '16px 20px', textAlign: 'left', color: 'var(--text-secondary)', fontWeight: '500', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>Aluno</th>
              
              <th colSpan={b1Activities.length + 1} className="head-bimestre" style={{ padding: '8px', textAlign: 'center', color: '#fff', fontWeight: 'bold', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>
                1º Bimestre
              </th>
              
              <th colSpan={b2Activities.length + 1} className="head-bimestre" style={{ padding: '8px', textAlign: 'center', color: '#fff', fontWeight: 'bold', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>
                2º Bimestre
              </th>
              
              <th colSpan={afActivities.length + 1} className="head-af" style={{ padding: '8px', textAlign: 'center', color: '#f59e0b', fontWeight: 'bold', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>
                Avaliação Final
              </th>
              
              <th rowSpan={2} style={{ padding: '16px 20px', textAlign: 'center', color: '#4ade80', fontWeight: 'bold', borderBottom: '1px solid var(--surface-border)' }}>
                Média Final
              </th>
            </tr>
            <tr>
              {b1Activities.map((act) => (
                <th key={act.id} style={{ padding: '12px', textAlign: 'center', color: 'var(--text-secondary)', fontWeight: '500', borderBottom: '1px solid var(--surface-border)', position: 'relative' }}>
                  <button onClick={() => handleDeleteActivity(act.id)} style={{ position: 'absolute', top: '4px', right: '4px', background: 'none', border: 'none', color: 'rgba(239, 68, 68, 0.6)', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '4px' }} title="Excluir Atividade" onMouseEnter={(e) => e.currentTarget.style.color = '#ef4444'} onMouseLeave={(e) => e.currentTarget.style.color = 'rgba(239, 68, 68, 0.6)'}>
                    <X size={12} strokeWidth={3} />
                  </button>
                  <div style={{ color: 'var(--text-primary)' }}>{act.name}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--accent)', marginTop: '2px' }}>Peso {act.weight}</div>
                  <button onClick={() => handleSaveGrades(act.id)} disabled={isSaving} style={{ marginTop: '6px', background: 'rgba(99, 102, 241, 0.1)', color: 'var(--accent)', border: '1px solid rgba(99, 102, 241, 0.3)', borderRadius: '4px', padding: '2px 6px', fontSize: '0.7rem', cursor: 'pointer' }}>Salvar</button>
                </th>
              ))}
              <th style={{ padding: '12px', textAlign: 'center', color: '#fff', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>Média B1</th>
              
              {b2Activities.map((act) => (
                <th key={act.id} style={{ padding: '12px', textAlign: 'center', color: 'var(--text-secondary)', fontWeight: '500', borderBottom: '1px solid var(--surface-border)', position: 'relative' }}>
                  <button onClick={() => handleDeleteActivity(act.id)} style={{ position: 'absolute', top: '4px', right: '4px', background: 'none', border: 'none', color: 'rgba(239, 68, 68, 0.6)', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '4px' }} title="Excluir Atividade" onMouseEnter={(e) => e.currentTarget.style.color = '#ef4444'} onMouseLeave={(e) => e.currentTarget.style.color = 'rgba(239, 68, 68, 0.6)'}>
                    <X size={12} strokeWidth={3} />
                  </button>
                  <div style={{ color: 'var(--text-primary)' }}>{act.name}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--accent)', marginTop: '2px' }}>Peso {act.weight}</div>
                  <button onClick={() => handleSaveGrades(act.id)} disabled={isSaving} style={{ marginTop: '6px', background: 'rgba(99, 102, 241, 0.1)', color: 'var(--accent)', border: '1px solid rgba(99, 102, 241, 0.3)', borderRadius: '4px', padding: '2px 6px', fontSize: '0.7rem', cursor: 'pointer' }}>Salvar</button>
                </th>
              ))}
              <th style={{ padding: '12px', textAlign: 'center', color: '#fff', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>Média B2</th>

              {afActivities.length === 0 ? (
                <th style={{ padding: '12px', textAlign: 'center', color: 'var(--text-secondary)', fontWeight: '500', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>
                   -
                </th>
              ) : (
                afActivities.map((act) => (
                  <th key={act.id} style={{ padding: '12px', textAlign: 'center', color: '#f59e0b', fontWeight: '500', borderBottom: '1px solid var(--surface-border)', position: 'relative', borderRight: '1px solid var(--surface-border)' }}>
                    <button onClick={() => handleDeleteActivity(act.id)} style={{ position: 'absolute', top: '4px', right: '4px', background: 'none', border: 'none', color: 'rgba(239, 68, 68, 0.6)', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '4px' }} title="Excluir Atividade" onMouseEnter={(e) => e.currentTarget.style.color = '#ef4444'} onMouseLeave={(e) => e.currentTarget.style.color = 'rgba(239, 68, 68, 0.6)'}>
                      <X size={12} strokeWidth={3} />
                    </button>
                    <div style={{ color: '#f59e0b' }}>{act.name}</div>
                    <div style={{ fontSize: '0.75rem', color: '#f59e0b', opacity: 0.8, marginTop: '2px' }}>Peso {act.weight}</div>
                    <button onClick={() => handleSaveGrades(act.id)} disabled={isSaving} style={{ marginTop: '6px', background: 'rgba(245, 158, 11, 0.1)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '4px', padding: '2px 6px', fontSize: '0.7rem', cursor: 'pointer' }}>Salvar</button>
                  </th>
                ))
              )}

              {/*
                Coluna só de leitura: a nota da AF com o peso já aplicado, que é
                o valor que a secretaria pede lançado no sistema da Unifran.
                Não entra em cálculo nenhum — a Média Final continua vindo de
                calculateGrades(), igual a antes.
              */}
              <th style={{ padding: '12px', textAlign: 'center', color: '#f59e0b', fontWeight: '500', borderBottom: '1px solid var(--surface-border)', borderRight: '1px solid var(--surface-border)' }}>
                <div>Média AF</div>
                <div style={{ fontSize: '0.7rem', opacity: 0.8, fontWeight: 400 }}>com peso</div>
              </th>
            </tr>
          </thead>
          <tbody>
            {classData.enrollments.map((enrollment, index: number) => {
              const avgs = calculateFinalAvg(enrollment.id)
              // O mínimo acompanha o que já foi corrigido. Numa turma
              // "5 + 5 = 10" com um bimestre lançado o teto é 5, e comparar
              // com 6 pintava de vermelho até quem tirou 10 nas duas provas.
              const situacao = gradeStanding(classData.activities, notasDaTela(enrollment.id), calcMethod)
              const isApproved = situacao === 'APROVADO' || situacao === 'EM_DIA'

              // Tinta da linha: status do aluno tem prioridade, senão o
              // zebrado. `null` quando a linha não recebe cor nenhuma.
              const tintaDaLinha =
                enrollment.status === 'INATIVO' ? 'rgba(239, 68, 68, 0.07)'
                : enrollment.status === 'DESISTENTE' ? 'rgba(245, 158, 11, 0.07)'
                : index % 2 === 0 ? null
                : 'rgba(255,255,255,0.02)'

              return (
                <tr key={enrollment.id} style={{ borderBottom: '1px solid var(--surface-border)', background: tintaDaLinha ?? 'transparent' }}>
                  {/* A coluna do aluno é fixa, então precisa de fundo opaco
                      próprio: a tinta da linha entra como camada por cima. */}
                  <td
                    className="col-aluno"
                    style={{
                      padding: '12px 20px',
                      fontWeight: '500',
                      borderRight: '1px solid var(--surface-border)',
                      borderBottom: '1px solid var(--surface-border)',
                      backgroundImage: tintaDaLinha
                        ? `linear-gradient(${tintaDaLinha}, ${tintaDaLinha})`
                        : undefined,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {/* Destaque se tiver anotação */}
                      <span style={{ color: enrollment.notes ? '#f59e0b' : 'var(--text-primary)', fontWeight: enrollment.notes ? '600' : '500' }}>
                        {enrollment.student.name}
                      </span>
                      {enrollment.notes && (
                        <span title="Este aluno tem anotação">
                          <StickyNote size={13} color="#f59e0b" />
                        </span>
                      )}
                      <button
                        onClick={() => handleEditStudent(enrollment.student.id, enrollment.student.name)}
                        style={{ background: 'rgba(99,102,241,0.1)', border: '1px solid rgba(99,102,241,0.3)', color: 'var(--accent)', cursor: 'pointer', padding: '4px', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                        title="Editar Nome"
                      >
                        <Edit2 size={14} />
                      </button>
                      <button
                        onClick={() => handleOpenNotes(enrollment.id, enrollment.student.name, enrollment.notes || '')}
                        style={{ background: enrollment.notes ? 'rgba(245,158,11,0.15)' : 'rgba(255,255,255,0.05)', border: `1px solid ${enrollment.notes ? 'rgba(245,158,11,0.4)' : 'var(--surface-border)'}`, color: enrollment.notes ? '#f59e0b' : 'var(--text-secondary)', cursor: 'pointer', padding: '4px', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                        title={enrollment.notes ? 'Ver/Editar Anotação' : 'Adicionar Anotação'}
                      >
                        <StickyNote size={14} />
                      </button>
                    </div>
                  </td>
                  
                  {/* B1 Activities */}
                  {b1Activities.map((act) => (
                    <td key={act.id} style={{ padding: '12px', textAlign: 'center' }}>
                      <input 
                        type="number" min="0" max="10" step="0.1"
                        value={gradesState[enrollment.id]?.[act.id] ?? ''}
                        onChange={(e) => handleGradeChange(enrollment.id, act.id, e.target.value)}
                        style={estiloDaCelula(enrollment.id, act.id, { width: '60px', textAlign: 'center', padding: '6px', borderRadius: '4px', background: 'rgba(0,0,0,0.3)', border: '1px solid var(--surface-border)', color: '#fff' })}
                      />
                    </td>
                  ))}
                  <td style={{ padding: '12px', textAlign: 'center', fontWeight: 'bold', color: 'var(--text-secondary)', borderRight: '1px solid var(--surface-border)' }}>{avgs.b1Avg}</td>

                  {/* B2 Activities */}
                  {b2Activities.map((act) => (
                    <td key={act.id} style={{ padding: '12px', textAlign: 'center' }}>
                      <input 
                        type="number" min="0" max="10" step="0.1"
                        value={gradesState[enrollment.id]?.[act.id] ?? ''}
                        onChange={(e) => handleGradeChange(enrollment.id, act.id, e.target.value)}
                        style={estiloDaCelula(enrollment.id, act.id, { width: '60px', textAlign: 'center', padding: '6px', borderRadius: '4px', background: 'rgba(0,0,0,0.3)', border: '1px solid var(--surface-border)', color: '#fff' })}
                      />
                    </td>
                  ))}
                  <td style={{ padding: '12px', textAlign: 'center', fontWeight: 'bold', color: 'var(--text-secondary)', borderRight: '1px solid var(--surface-border)' }}>{avgs.b2Avg}</td>

                  {/* AF */}
                  {afActivities.length === 0 ? (
                    <td style={{ padding: '12px', textAlign: 'center', borderRight: '1px solid var(--surface-border)', color: 'var(--text-secondary)' }}>
                       -
                    </td>
                  ) : (
                    afActivities.map((act) => {
                      /*
                        A AF fica liberada só para quem está abaixo da média.
                        Quem já tem nota de AF lançada continua editável, para
                        que uma nota antiga nunca fique presa na tela.
                      */
                      const temNotaDeAf = typeof gradesState[enrollment.id]?.[act.id] === 'number'
                      const afBloqueada = !avgs.precisaDeAf && !temNotaDeAf

                      return (
                        <td key={act.id} style={{ padding: '12px', textAlign: 'center', borderRight: '1px solid var(--surface-border)' }}>
                          <input 
                            type="number" min="0" max="10" step="0.1"
                            value={gradesState[enrollment.id]?.[act.id] ?? ''}
                            onChange={(e) => handleGradeChange(enrollment.id, act.id, e.target.value)}
                            placeholder={afBloqueada ? '—' : '-'}
                            disabled={afBloqueada}
                            title={afBloqueada ? 'Aluno já está na média: não faz avaliação final' : undefined}
                            style={estiloDaCelula(enrollment.id, act.id, afBloqueada
                              ? { width: '60px', textAlign: 'center', padding: '6px', borderRadius: '4px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--surface-border)', color: 'var(--text-secondary)', cursor: 'not-allowed' }
                              : { width: '60px', textAlign: 'center', padding: '6px', borderRadius: '4px', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.3)', color: '#f59e0b' })}
                          />
                        </td>
                      )
                    })
                  )}

                  {/* Média AF: a nota da AF já com o peso, apenas para leitura. */}
                  <td style={{ padding: '12px', textAlign: 'center', fontWeight: 'bold', color: '#f59e0b', borderRight: '1px solid var(--surface-border)' }}>
                    {avgs.afAvgComPeso ?? '-'}
                  </td>

                  {/* Final */}
                  <td style={{ padding: '12px 20px', textAlign: 'center' }}>
                    <span style={{ 
                      display: 'inline-block', padding: '4px 12px', borderRadius: '16px', fontWeight: 'bold',
                      background: isApproved ? 'rgba(74, 222, 128, 0.2)' : 'rgba(248, 113, 113, 0.2)',
                      color: isApproved ? '#4ade80' : '#f87171'
                    }}>
                      {avgs.final}
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>

      {/* Modal de Anotações */}
      {notesModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <div className="glass-panel" style={{ width: '100%', maxWidth: '480px', padding: '32px', animation: 'slideUp 0.3s ease' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <StickyNote size={20} color="#f59e0b" />
                Anotação — {notesModal.studentName}
              </h3>
              <button onClick={() => setNotesModal(null)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <X size={22} />
              </button>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '12px' }}>
              Esta anotação é privada e visível apenas para você.
            </p>
            <textarea
              value={notesText}
              onChange={(e) => setNotesText(e.target.value)}
              placeholder="Ex: Aluno afastado — enviar atividades por e-mail. Contato: aluno@email.com"
              rows={5}
              style={{ width: '100%', padding: '12px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid var(--surface-border)', color: '#fff', fontFamily: 'inherit', fontSize: '0.95rem', resize: 'vertical', outline: 'none', boxSizing: 'border-box' }}
              autoFocus
            />
            <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
              <button
                onClick={handleSaveNotes}
                disabled={isSavingNotes}
                className="btn-primary"
                style={{ flex: 1, justifyContent: 'center' }}
              >
                {isSavingNotes ? 'Salvando...' : 'Salvar Anotação'}
              </button>
              {notesModal.currentNotes && (
                <button
                  onClick={() => setNotesText('')}
                  style={{ padding: '10px 16px', borderRadius: '8px', border: '1px solid rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.1)', color: '#ef4444', cursor: 'pointer', fontSize: '0.85rem' }}
                  title="Limpar anotação"
                >
                  Limpar
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
